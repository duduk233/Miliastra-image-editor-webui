import copy
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

from fastapi import HTTPException
from PIL import Image
from pydantic import ValidationError

from app import lua_scene
from app.main import (ExportRequest, SceneDocumentModel, export_container_node, export_lua,
                      normalize_scene, parse_json_scene, parse_lua_scene, scene_to_css,
                      scene_to_gia_document, scene_to_png_bytes, scene_to_svg)
from test_client_ui_export import body, content, decode, guid, layouts, related
from vendor.primitive_shape.gia_lua import _children, _get, _message, _messages, _vector


def leaf(value, **extra):
    return dict(id=value, kind="element", visible=True, locked=False, **extra)


def sample():
    return {
        "canvas": {"width": 200, "height": 160, "mask": {"enabled": False}},
        "elements": [dict(id=value, name=value, type="rectangle", x=100, y=80,
                          width=30, height=20, color=color, opacity=1, zIndex=i,
                          isBackground=value == "a")
                     for i, (value, color) in enumerate((("a", "#ff0000"), ("b", "#00ff00"), ("c", "#0000ff")))],
        "layers": [leaf("c"), dict(id="outer", kind="group", name="外组", visible=False, locked=True,
            children=[leaf("a"), dict(id="inner", kind="group", name="内组", children=[dict(leaf("b"), visible=False)])])],
    }


class SceneLayerTests(unittest.TestCase):
    def test_legacy_import_shapes_and_wrappers_synthesize_flat_layers(self):
        raw = sample()
        raw.pop("layers")
        raw["elements"].reverse()
        for payload in (raw, {"scene": raw}, {"elements": raw["elements"]}, raw["elements"]):
            with self.subTest(payload_type=type(payload).__name__):
                document = parse_json_scene(json.dumps(payload))
                self.assertEqual([node.id for node in document.layers], ["a", "b", "c"])
                self.assertTrue(all(node.visible and not node.locked for node in document.layers))
        raw["elements"][1]["id"] = raw["elements"][0]["id"]
        self.assertEqual(len({e.id for e in parse_json_scene(json.dumps(raw)).elements}), 3)

    def test_tree_order_json_and_saved_group_roundtrip(self):
        raw = sample()
        raw["library"] = {"savedItems": [{"id": "saved", "name": "组合", "group":
            {"elements": raw["elements"], "layers": raw["layers"]}}]}
        document = parse_json_scene(json.dumps(raw))
        self.assertEqual([e.id for e in document.elements], ["c", "a", "b"])
        self.assertEqual([e.zIndex for e in document.elements], [0, 1, 2])
        self.assertEqual(parse_json_scene(document.model_dump_json()), document)
        self.assertEqual(document.library.savedItems[0].group.layers, document.layers)
        simplified = parse_json_scene(json.dumps({"elements": raw["elements"], "layers": raw["layers"]}))
        self.assertEqual(simplified.layers, document.layers)

    def test_invalid_explicit_tree_is_rejected_instead_of_losing_elements(self):
        for transform in (
            lambda r: r["layers"].append(leaf("a")),
            lambda r: r["layers"].append(leaf("missing")),
            lambda r: r["layers"].pop(0),
            lambda r: r["layers"][1].update(id="a"),
            lambda r: r["layers"][1].update(visible="false"),
            lambda r: r["layers"][0].update(children=[leaf("b")]),
        ):
            raw = sample()
            transform(raw)
            with self.assertRaises((HTTPException, ValidationError)):
                parse_json_scene(json.dumps(raw))

    def test_depth_limit_and_empty_groups(self):
        raw = sample()
        node = raw["layers"][1]
        for i in range(34):
            node = dict(id=f"depth-{i}", kind="group", children=[node])
        raw["layers"][1] = node
        with self.assertRaises(HTTPException):
            parse_json_scene(json.dumps(raw))
        empty = normalize_scene(SceneDocumentModel.model_validate({"canvas": {"mask": {"enabled": False}}, "layers": [dict(id="empty", kind="group")]}))
        _, root, units = decode(export_container_node(ExportRequest(scene=empty)).body)
        self.assertEqual(len(units), 2)
        self.assertEqual(related(root), [guid(units[1])])
        self.assertEqual(parse_lua_scene(export_lua(ExportRequest(scene=empty)).body.decode()).layers, empty.layers)

    def test_flat_exports_use_effective_visibility_and_tree_order(self):
        raw = sample()
        hidden = parse_json_scene(json.dumps(raw))
        self.assertEqual(Image.open(io.BytesIO(scene_to_png_bytes(hidden))).getpixel((100, 80)), (0, 0, 255, 255))
        raw["layers"][1]["visible"] = True
        shown = parse_json_scene(json.dumps(raw))
        self.assertEqual(Image.open(io.BytesIO(scene_to_png_bytes(shown))).getpixel((100, 80)), (255, 0, 0, 255))
        for drawing in (scene_to_css(shown), scene_to_svg(shown)):
            self.assertIn("#ff0000", drawing)
            self.assertNotIn("#00ff00", drawing)
        gia = scene_to_gia_document(shown)
        self.assertEqual(len(gia["elements"]), 2)
        self.assertEqual([e["is_background"] for e in gia["elements"]], [False, False])
        self.assertEqual(len(hidden.elements), 3)

    def test_hidden_unsupported_nodes_are_omitted_only_for_flat_exports(self):
        raw = sample()
        raw["elements"][0].update(type="prefab", prefabId=1)
        document = parse_json_scene(json.dumps(raw))
        self.assertIn("#0000ff", scene_to_css(document))
        with self.assertRaises(HTTPException):
            export_container_node(ExportRequest(scene=document))

    def test_flat_native_exports_keep_legacy_background_priority_after_normalization(self):
        raw = sample()
        raw["layers"] = [leaf("c"), dict(leaf("b"), visible=False), leaf("a")]
        document = parse_json_scene(json.dumps(raw))
        self.assertEqual([e.id for e in document.elements], ["c", "b", "a"])
        tables = lua_scene.read_drawing(export_lua(ExportRequest(scene=document)).body.decode())["layers"]
        self.assertEqual(tables["IMAGE_LAYERS"], [["a", "", True], ["c", "", True], ["b", "", False]])
        self.assertEqual(tables["LAYER_ORDER"], [[1, 1], [1, 2], [1, 3]])
        _, root, units = decode(export_container_node(ExportRequest(scene=document)).body)
        self.assertEqual(related(root), [guid(u) for u in units[1:]])
        self.assertEqual([_get(_message(body(u, 86, 14), 17), 503) for u in units[1:]], [0, 0, 1])

    def test_container_native_tree_order_hidden_fields_and_mask_coordinates(self):
        raw = sample()
        raw["canvas"]["mask"] = dict(enabled=True, shapeType=1, x=10, y=15, width=100, height=90)
        raw["elements"][0]["luaMask"] = dict(enabled=True, offsetX=7, offsetY=9)
        document = parse_json_scene(json.dumps(raw))
        _, root, units = decode(export_container_node(ExportRequest(scene=document)).body)
        canvas, c, outer, mask, a, inner, b = units[1:]
        expected = [(root, [canvas]), (canvas, [c, outer]), (outer, [mask, inner]), (mask, [a]), (inner, [b])]
        for parent, children in expected:
            ids = list(map(guid, children))
            self.assertEqual(related(parent), ids)
            self.assertEqual(_children(content(parent)), ids)
            for child in children:
                self.assertEqual(_get(content(child), 504), guid(parent))
        indices = [_get(_message(list(_messages(content(u), 502))[1], 12), 501) for u in units]
        self.assertEqual(len(set(indices)), len(units))
        for u in units[1:]:
            self.assertEqual(_get(u, 5), 15)
        for u in (outer, inner):
            self.assertEqual(_get(layouts(u)[0], 502), 25)
        for u, hidden in ((outer, 1), (inner, 0), (a, 0), (b, 1)):
            settings = body(u, 86, 14)
            self.assertEqual(_get(_message(settings, 17), 503), hidden)
            self.assertEqual(_get(settings, 502), 0)  # Hidden is not inactive.
        self.assertEqual(_vector(layouts(outer)[1][0][1], 504), [-10, -15])
        self.assertEqual(_vector(layouts(inner)[1][0][1], 504), [0, 0])
        self.assertEqual(_vector(layouts(mask)[1][0][1], 504), [7, -9])
        self.assertEqual(_vector(layouts(a)[1][0][1], 504), [-7, 9])

    def test_lua_snapshot_and_literal_tables_preserve_structure_and_own_visibility(self):
        document = parse_json_scene(json.dumps(sample()))
        source = export_lua(ExportRequest(scene=document)).body.decode()
        restored = parse_lua_scene(source)
        self.assertEqual(restored.elements, document.elements)
        self.assertEqual(restored.layers, document.layers)
        drawing = lua_scene.read_drawing(source)
        tables = drawing["layers"]
        self.assertEqual(tables["LAYER_GROUPS"], [["outer", "", "外组", False], ["inner", "outer", "内组", True]])
        self.assertEqual(tables["IMAGE_LAYERS"], [["c", "", True], ["a", "outer", True], ["b", "inner", False]])
        literal = parse_lua_scene(source.split(lua_scene.METADATA_PREFIX)[0])
        self.assertEqual([e.id for e in literal.elements], ["c", "a", "b"])
        self.assertFalse(literal.layers[1].visible)
        self.assertTrue(literal.layers[1].children[0].visible)
        self.assertIn("GROUP_PREFAB_ID = 0", source)
        self.assertIn("GetPrimitiveGroup", source)

    def test_lua_layer_edits_invalidate_snapshot_and_invalid_references_fail(self):
        source = export_lua(ExportRequest(scene=parse_json_scene(json.dumps(sample())))).body.decode()
        edited = source.replace('{"outer","","外组",false}', '{"outer","","外组",true}', 1)
        restored = parse_lua_scene(edited)
        self.assertTrue(restored.layers[1].visible)
        self.assertFalse(restored.layers[1].locked)  # Stale editor metadata was discarded.
        self.assertTrue(any("edited" in w for w in restored.meta.warnings))
        for edited in (source.replace('{"inner","outer"', '{"inner","inner"', 1),
                       source.replace('{"b","inner",false}', '{"a","inner",false}', 1),
                       re.sub(r'(?m)^local LAYER_ORDER = .*$', 'local LAYER_ORDER = {}', source)):
            with self.assertRaises(HTTPException):
                parse_lua_scene(edited)

    @unittest.skipUnless(os.environ.get("FENGARI_MODULE_PATH"), "set FENGARI_MODULE_PATH for native layer runtime contracts")
    def test_lua_vm_nested_parenting_visibility_order_restart_and_failure_cleanup(self):
        raw = sample()
        raw["elements"][0]["luaMask"] = dict(enabled=True, offsetX=7, offsetY=9)
        raw["elements"][1].update(type="textbox", textBox=dict(text="nested", visible=False, anchorType="custom", anchorMinX=.2, anchorMaxX=.8, pivotX=.25))
        document = parse_json_scene(json.dumps(raw))
        source = export_lua(ExportRequest(scene=document)).body
        with tempfile.TemporaryDirectory(prefix="layer-lua-") as directory:
            path = Path(directory) / "scene.lua"
            path.write_bytes(source)
            result = subprocess.run(["node", str(Path(__file__).with_name("check_layer_lua.cjs")), os.environ["FENGARI_MODULE_PATH"], str(path)], capture_output=True, text=True, timeout=30)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
