"""Literal layer tables and native container runtime for the Lua adapter."""
from .scene_layers import MAX_DEPTH, export_layers, walk_layers


def needs_layer_runtime(scene):
    return any(node["kind"] == "group" or not node.get("visible", True)
               for node, _, _, _ in walk_layers(scene.get("layers") or []))


def build_tables(scene, image_ids, text_ids):
    entries = list(walk_layers(export_layers(scene)))
    by_id = {node["id"]: (node, parent) for node, parent, _, _ in entries}
    groups = [[node["id"], parent or "", node.get("name", ""), node.get("visible", True)]
              for node, parent, _, _ in entries if node["kind"] == "group"]
    def leaves(ids):
        return [[value, by_id[value][1] or "", by_id[value][0].get("visible", True)] for value in ids]
    images, texts = leaves(image_ids), leaves(text_ids)
    refs = {row[0]: [kind, i + 1] for kind, table in ((1, images), (2, texts), (3, groups)) for i, row in enumerate(table)}
    order = [refs[node["id"]] for node, _, _, _ in entries if node["id"] in refs]
    return {"LAYER_GROUPS": groups, "IMAGE_LAYERS": images, "TEXT_LAYERS": texts, "LAYER_ORDER": order}


def read_tables(source, literal, image_count, text_count):
    names = ("LAYER_GROUPS", "IMAGE_LAYERS", "TEXT_LAYERS", "LAYER_ORDER")
    tables = {name: literal(source, name, required=False) for name in names}
    if all(value is None for value in tables.values()):
        return None
    if any(not isinstance(value, list) for value in tables.values()):
        raise ValueError("Layer drawing requires all four layer arrays")
    groups, images, texts, order = (tables[name] for name in names)
    if len(images) != image_count or len(texts) != text_count:
        raise ValueError("Layer tables must reference every drawing control")
    ids, parents, depths = set(), set(), {"": 0}
    for table, size in ((groups, 4), (images, 3), (texts, 3)):
        for row in table:
            if not isinstance(row, list) or len(row) != size or not isinstance(row[0], str) or not row[0] or row[0] in ids:
                raise ValueError("Invalid or duplicate layer drawing id")
            if not isinstance(row[1], str) or (row[1] and row[1] not in parents) or type(row[-1]) is not bool:
                raise ValueError("Invalid layer parent or visibility")
            if size == 4 and not isinstance(row[2], str):
                raise ValueError("Group name must be a string")
            ids.add(row[0])
            if size == 4:
                depth = depths[row[1]] + 1
                if depth > MAX_DEPTH:
                    raise ValueError("Layer nesting is too deep")
                depths[row[0]] = depth
                parents.add(row[0])
    expected = {(kind, i + 1) for kind, table in ((1, images), (2, texts), (3, groups)) for i in range(len(table))}
    actual = []
    for row in order:
        if not isinstance(row, list) or len(row) != 2 or any(type(value) is not int for value in row):
            raise ValueError("Invalid LAYER_ORDER entry")
        actual.append(tuple(row))
    if len(actual) != len(expected) or set(actual) != expected:
        raise ValueError("LAYER_ORDER must reference every layer exactly once")
    return tables


def restore_layers(scene, tables):
    groups, images, texts = (tables[name] for name in ("LAYER_GROUPS", "IMAGE_LAYERS", "TEXT_LAYERS"))
    by_old_id = {item["id"]: item for item in scene["elements"]}
    nodes, elements = {}, {}
    for row in groups:
        nodes[row[0]] = {"id": row[0], "kind": "group", "name": row[2], "visible": row[3], "locked": False, "children": []}
    for table, prefix in ((images, "lua-"), (texts, "lua-text-")):
        for i, row in enumerate(table, 1):
            item = by_old_id[f"{prefix}{i}"]
            item["id"] = row[0]
            elements[row[0]] = item
            nodes[row[0]] = {"id": row[0], "kind": "element", "visible": row[2], "locked": False}
    root = []
    lookup = {1: images, 2: texts, 3: groups}
    for kind, i in tables["LAYER_ORDER"]:
        row = lookup[kind][i - 1]
        (nodes[row[1]]["children"] if row[1] else root).append(nodes[row[0]])
    ordered = []
    for node, _, _, _ in walk_layers(root):
        if node["kind"] == "element":
            item = elements[node["id"]]
            item["zIndex"] = len(ordered)
            ordered.append(item)
    scene.update(layers=root, elements=ordered)
    return scene


RUNTIME = '''
local layerGroups = {}
local layerControls = {}
-- Stable editor IDs can be read in LAYER_GROUPS; names remain available on controls.
function GetPrimitiveGroup(id)
    return layerGroups[id]
end
local function LayerParent(row, root)
    if row[2] == "" then return root end
    local parent = layerGroups[row[2]]
    if parent == nil then error("Missing primitive group: " .. row[2]) end
    return parent
end
local function RegisterLayer(row, control, wrapper)
    local target = wrapper or control
    layerControls[row[1]] = target
    control:SetActive(true)
    if wrapper ~= nil then
        wrapper:SetVisible(row[3])
    elseif not row[3] then
        control:SetVisible(false)
    end
end
'''

BUILD = '''
        layerGroups, layerControls = {}, {}
        if #LAYER_GROUPS > 0 and (type(GROUP_PREFAB_ID) ~= "number" or GROUP_PREFAB_ID <= 0 or GROUP_PREFAB_ID % 1 ~= 0) then
            error("请填写 GROUP_PREFAB_ID：仅存为模板的空容器控件索引")
        end
        for _, row in ipairs(LAYER_GROUPS) do
            local group = game.InstantiateClientUIControl(GROUP_PREFAB_ID, LayerParent(row, parent))
            if group == nil then error("容器模板无法实例化，请确认已设为仅存为模板") end
            table.insert(created, group)
            layerGroups[row[1]], layerControls[row[1]] = group, group
            group.name = row[3]
            group:SetAnchorMin(0.5, 0.5)
            group:SetAnchorMax(0.5, 0.5)
            group:SetPivot(0.5, 0.5)
            group:SetSizeDelta(ROOT[3], ROOT[4])
            group:SetLocalScale(1, 1, 1)
            group:SetLocalRotation(0, 0, 0)
            group:SetAnchoredPosition(0, 0)
            group:SetActive(true)
            group:SetVisible(row[4])
        end
'''

ORDER = '''
        for _, entry in ipairs(LAYER_ORDER) do
            local rows = entry[1] == 1 and IMAGE_LAYERS or (entry[1] == 2 and TEXT_LAYERS or LAYER_GROUPS)
            local control = layerControls[rows[entry[2]][1]]
            if control == nil then error("Missing layer control") end
            control:SetAsLastSibling()
        end
'''
