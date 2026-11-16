"use strict";

const search = document.querySelector("#search");
const onlyExposed = document.querySelector("#only-exposed");
const groups = document.querySelector("#groups");
const totals = document.querySelector("#totals");
const status = document.querySelector("#status");
const save = document.querySelector("#save");

let catalog;
let rows = [];
let saving = false;
let initialized = false;
const openGroups = new Set();

const behavior = {
    automation: "开启会启用自动化",
    script: "开启运行脚本，关闭停止运行",
    scene: "开启会激活场景",
};

function element(tag, properties = {}, ...children) {
    const node = Object.assign(document.createElement(tag), properties);
    node.append(...children);
    return node;
}

async function request(action, extra = {}) {
    const hass = window.parent.document.querySelector("home-assistant")?.hass;
    if (!hass) throw new Error("请在 Home Assistant 的 HAVCS 侧栏中打开本页");
    const response = await hass.fetchWithAuth("/havcs/device", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
    });
    if (!response.ok) throw new Error(`设备请求失败（HTTP ${response.status}）`);
    const result = await response.json();
    if (result.code !== "ok") throw new Error(result.Msg || "设备请求失败");
    return result.data;
}

function load(data) {
    catalog = data;
    rows = data.rows.map(row => ({ ...row, original: row }));
    if (!initialized) {
        const first = Object.keys(data.groups).find(key => rows.some(row => row.group === key));
        if (first) openGroups.add(first);
        initialized = true;
    }
    search.disabled = false;
    onlyExposed.disabled = false;
    render();
}

function changeFor(row) {
    const { original } = row;
    if (!row.device_id && !row.exposed) return null;
    const change = { device_id: row.device_id, entity_id: row.entities[0], exposed: row.exposed };
    if (row.name.trim() !== original.name) change.name = row.name.trim();
    if (row.type !== original.type) change.type = row.type;
    if (row.exposed !== original.exposed || "name" in change || "type" in change) return change;
    return null;
}

function updateStatus(message = "", error = false) {
    const count = rows.filter(changeFor).length;
    totals.textContent = `已选 ${rows.filter(row => row.exposed).length} 项 · 共 ${rows.length} 项`;
    save.disabled = saving || count === 0;
    save.textContent = saving ? "正在保存…" : "保存更改";
    status.classList.toggle("error", error);
    status.textContent = message || (count ? `${count} 项待保存` : "没有待保存的更改");
}

function editField(row, key, label, input, defaultValue) {
    input.setAttribute("aria-label", `${row.entities.join("、")} · ${label}`);
    const reset = element("button", { type: "button", className: "reset", textContent: "恢复默认" });
    const refresh = () => {
        reset.hidden = row[key] === defaultValue;
        updateStatus();
    };
    input.addEventListener(key === "name" ? "input" : "change", () => {
        row[key] = input.value;
        refresh();
    });
    reset.addEventListener("click", () => {
        row[key] = defaultValue;
        input.value = defaultValue;
        input.focus();
        refresh();
    });
    reset.hidden = row[key] === defaultValue;
    return element("div", { className: "field" },
        element("span", { className: "caption", textContent: label }), input, reset);
}

function renderRow(row) {
    const checkbox = element("input", { type: "checkbox", checked: row.exposed });
    checkbox.setAttribute("aria-label", `暴露 ${row.ha_name} 给小度`);
    checkbox.addEventListener("change", () => {
        row.exposed = checkbox.checked;
        if (onlyExposed.checked) render();
        else {
            updateGroupCount(checkbox.closest("details"), row.group);
            updateStatus();
        }
    });
    const entity = element("div", { className: "entity" },
        element("strong", { textContent: row.ha_name }),
        element("small", { textContent: row.entities.join("、") }));
    if (behavior[row.group]) entity.append(element("small", { textContent: behavior[row.group] }));

    const name = editField(row, "name", "小度名称",
        element("input", { type: "text", value: row.name, required: true }), row.ha_name);
    let type;
    if (row.types.length > 1 || (row.types.length === 1 && row.type !== row.types[0])) {
        const select = element("select");
        for (const choice of row.types) select.add(new Option(catalog.types[choice], choice));
        select.value = row.type;
        type = editField(row, "type", "小度类型", select, row.recommended_type);
    } else {
        type = element("div", { className: "field" }, element("span", { className: "caption", textContent: "小度类型" }),
            catalog.types[row.type] || row.type);
    }
    return element("div", { className: "row" }, checkbox, entity, name, type);
}

function updateGroupCount(details, key) {
    const members = rows.filter(row => row.group === key);
    details.querySelector("summary span").textContent = `已选 ${members.filter(row => row.exposed).length} / ${members.length}`;
}

function render() {
    const query = search.value.trim().toLocaleLowerCase();
    const visible = rows.filter(row => (!onlyExposed.checked || row.exposed)
        && [row.ha_name, row.name, ...row.entities].some(value => value.toLocaleLowerCase().includes(query)));
    const sections = [];
    for (const [key, label] of Object.entries(catalog.groups)) {
        const members = visible.filter(row => row.group === key);
        if (!members.length) continue;
        const details = element("details", { open: Boolean(query) || onlyExposed.checked || openGroups.has(key) });
        const summary = element("summary", {}, label, element("span"));
        details.addEventListener("toggle", () => {
            if (query || onlyExposed.checked) return;
            if (details.open) openGroups.add(key);
            else openGroups.delete(key);
        });
        const tools = element("div", { className: "group-tools" });
        for (const [label, exposed] of [[query ? "勾选匹配项" : "勾选本组", true], ["取消勾选", false]]) {
            const button = element("button", { type: "button", textContent: label });
            button.addEventListener("click", () => {
                for (const row of members) row.exposed = exposed;
                render();
            });
            tools.append(button);
        }
        details.append(summary, tools, ...members.map(renderRow));
        updateGroupCount(details, key);
        sections.push(details);
    }
    groups.replaceChildren(...(sections.length ? sections : [element("p", { textContent: "没有匹配的实体" })]));
    updateStatus();
}

search.addEventListener("input", render);
onlyExposed.addEventListener("change", render);
save.addEventListener("click", async () => {
    const changes = rows.map(changeFor).filter(Boolean);
    if (!changes.length || saving) return;
    saving = true;
    groups.inert = true;
    search.disabled = true;
    onlyExposed.disabled = true;
    updateStatus();
    let message;
    let error = false;
    try {
        load(await request("saveExposure", { changes }));
        message = "已保存 · 可在小度 App 重新发现设备";
    } catch (err) {
        message = err.message;
        error = true;
    } finally {
        saving = false;
        groups.inert = false;
        search.disabled = false;
        onlyExposed.disabled = false;
        updateStatus(message, error);
    }
});

window.addEventListener("beforeunload", event => {
    if (rows.some(changeFor)) event.preventDefault();
});

request("getExposure").then(load).catch(err => {
    totals.textContent = "无法读取设备列表";
    updateStatus(err.message, true);
});
