"""Build and update the batch exposure list for DuerOS."""

import os
from pathlib import Path
from tempfile import NamedTemporaryFile

from homeassistant.util.yaml import save_yaml

from .const import DEVICE_TYPE_DICT

VIRTUAL_SWITCH_DOMAINS = {"input_boolean", "automation", "script", "scene"}
GROUP_NAMES = {
    "light": "灯光", "switch": "开关", "cover": "窗帘", "fan": "风扇",
    "climate": "空调", "media_player": "播放器", "vacuum": "扫地机",
    "humidifier": "加湿与除湿", "input_boolean": "辅助开关",
    "automation": "自动化", "script": "脚本", "scene": "场景",
}
SWITCH_TYPES = ["switch", "light", "fan"]


def defaults(entity_id, state):
    """Return default name, type and compatible choices for an entity."""
    domain = entity_id.split(".", 1)[0]
    name = state.name if state else entity_id
    if domain in VIRTUAL_SWITCH_DOMAINS or domain == "switch":
        return name, "switch", SWITCH_TYPES
    choices = [domain, "switch"] if domain in GROUP_NAMES else []
    return name, choices[0] if choices else "switch", choices


def entity_ids(device):
    entities = device["entity_id"]
    return [entities] if isinstance(entities, str) else entities


def exposed(device):
    platforms = device.get("visable", ["dueros"])
    return platforms == "dueros" if isinstance(platforms, str) else "dueros" in platforms


def exposure_list(hass, devices):
    """Include every existing mapping and unassigned supported entities."""
    rows = []
    assigned = set()

    def row(entities, device_id=None, device=None):
        entity_id = entities[0]
        domain = entity_id.split(".", 1)[0] if len(entities) == 1 else "custom"
        name, device_type, choices = defaults(entity_id, hass.states.get(entity_id))
        current = device or {}
        current_type = current.get("type", device_type)
        return {
            "id": device_id or entity_id, "device_id": device_id, "entities": entities,
            "group": domain if domain in GROUP_NAMES else "custom",
            "exposed": exposed(current) if device_id else False,
            "ha_name": name, "name": current.get("name", name), "type": current_type,
            "types": list(dict.fromkeys([*choices, current_type])) if choices and len(entities) == 1 else [],
            "recommended_type": device_type,
        }

    for device_id, device in devices.items():
        entities = entity_ids(device)
        assigned.update(entities)
        rows.append(row(entities, device_id, device))
    for state in hass.states.async_all():
        if state.domain in GROUP_NAMES and state.entity_id not in assigned:
            rows.append(row([state.entity_id]))
    rows.sort(key=lambda item: (item["ha_name"].casefold(), item["id"]))
    return {
        "groups": {**GROUP_NAMES, "custom": "其他及多实体设备"},
        "types": {key: value["cn_name"] for key, value in DEVICE_TYPE_DICT.items()},
        "rows": rows,
    }


def new_actions(hass, manager, state):
    """Use the entity domain for capabilities even when its display type differs."""
    domain = state.domain
    if domain == "scene":
        return ["turn_on"]
    if domain == "light":
        actions = ["turn_on", "turn_off", "query_turnonstate"]
        modes = set(state.attributes.get("supported_color_modes") or ())
        if modes - {"onoff", "unknown"}:
            actions.extend(["set_brightness", "increase_brightness", "decrease_brightness"])
        if modes & {"hs", "xy", "rgb", "rgbw", "rgbww"}:
            actions.append("set_color")
        if "color_temp" in modes:
            actions.extend(["set_colortemperature", "increment_colortemperature", "decrement_colortemperature"])
        return actions
    if domain in VIRTUAL_SWITCH_DOMAINS:
        return ["turn_on", "turn_off", "query_turnonstate"]
    return manager.get_device_actions(hass, state.entity_id, {}, domain)


def apply_changes(hass, manager, devices, changes):
    """Validate and apply changes to a copy of the current mappings."""
    if not isinstance(changes, list) or not changes:
        raise ValueError("没有可保存的设备变更")
    updated = devices.copy()
    assigned = {entity for device in devices.values() for entity in entity_ids(device)}
    for change in changes:
        if not isinstance(change, dict) or not isinstance(change.get("exposed"), bool):
            raise ValueError("设备变更格式无效")
        enabled = change["exposed"]
        device_id = change.get("device_id")
        if device_id is not None and not isinstance(device_id, str):
            raise ValueError("设备 ID 无效")
        if device_id is not None:
            current = updated.get(device_id)
            if current is None:
                raise ValueError("设备配置已变化，请刷新后重试")
            entities = entity_ids(current)
            device = current.copy()
        else:
            entity_id = change.get("entity_id")
            state = hass.states.get(entity_id) if isinstance(entity_id, str) else None
            if state is None or state.domain not in GROUP_NAMES or entity_id in assigned:
                raise ValueError("实体不可用或已有设备映射，请刷新后重试")
            if not enabled:
                continue
            entities = [entity_id]
            device = {"entity_id": entities, "actions": new_actions(hass, manager, state)}
            assigned.add(entity_id)

        entity_id = entities[0]
        default_name, default_type, choices = defaults(entity_id, hass.states.get(entity_id))
        if device_id is None or "name" in change:
            name = change.get("name", default_name)
            if not isinstance(name, str) or not name.strip():
                raise ValueError(f"{entity_id} 的小度名称不能为空")
            device["name"] = name.strip()
        if device_id is None or "type" in change:
            device_type = change.get("type", default_type)
            if not isinstance(device_type, str) or len(entities) != 1 or device_type not in choices:
                raise ValueError(f"{entity_id} 的小度类型无效")
            device["type"] = device_type
            if device_id is None:
                device["icon"] = DEVICE_TYPE_DICT[device_type]["icon"]
                object_id = entity_id.split(".", 1)[1]
                device_id = f"havcs.{device_type}_{object_id}"
                suffix = 2
                while device_id in updated:
                    device_id = f"havcs.{device_type}_{object_id}_{suffix}"
                    suffix += 1

        platforms = device.get("visable", [])
        platforms = [platforms] if isinstance(platforms, str) else list(platforms)
        if enabled and "dueros" not in platforms:
            platforms.append("dueros")
        if not enabled:
            platforms = [platform for platform in platforms if platform != "dueros"]
        device["visable"] = platforms
        updated[device_id] = device
    return updated


def save_devices(path, devices):
    """Replace the YAML file only after a complete write."""
    path = Path(path)
    with NamedTemporaryFile(dir=path.parent, delete=False) as temporary:
        temp_path = Path(temporary.name)
    try:
        save_yaml(str(temp_path), devices)
        os.replace(temp_path, path)
    finally:
        temp_path.unlink(missing_ok=True)
