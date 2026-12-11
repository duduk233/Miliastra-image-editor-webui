import asyncio
import io
import json
import unittest
from unittest import mock

from fastapi import HTTPException
from PIL import Image

from app.main import (
    CanvasModel,
    ExportRequest,
    SceneDocumentModel,
    SceneElementModel,
    TextBoxModel,
    app,
    export_json,
    parse_json_scene,
    parse_css_scene,
    parse_svg_scene,
    scene_to_css,
    scene_to_svg,
    scene_to_png_bytes,
)
from app.spine_motion import compile_motion


async def asgi_post(path: str, payload: dict):
    """POST through the real ASGI app without requiring an extra HTTP client package."""
    body = json.dumps(payload).encode("utf-8")
    messages = [{"type": "http.request", "body": body, "more_body": False}]
    sent = []

    async def receive():
        return messages.pop(0) if messages else {"type": "http.disconnect"}

    async def send(message):
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("ascii"),
        "root_path": "",
        "query_string": b"",
        "headers": [
            (b"host", b"testserver"),
            (b"content-type", b"application/json"),
            (b"content-length", str(len(body)).encode("ascii")),
        ],
        "client": ("testclient", 50000),
        "server": ("testserver", 80),
    }
    await app(scope, receive, send)
    status = next(message["status"] for message in sent if message["type"] == "http.response.start")
    data = b"".join(message.get("body", b"") for message in sent if message["type"] == "http.response.body")
    return status, json.loads(data) if data else None


def base_scene(**updates):
    payload = {
        "canvas": {"width": 120, "height": 80},
        "elements": [
            {"id": "card", "type": "rectangle", "x": 60, "y": 40, "width": 40, "height": 24},
        ],
    }
    payload.update(updates)
    return payload


def spine_scene():
    return base_scene(
        elements=[
            {"id": "left", "type": "rectangle", "x": 40, "y": 40, "width": 20, "height": 20},
            {"id": "right", "type": "rectangle", "x": 80, "y": 40, "width": 20, "height": 20},
        ],
        layers=[
            {
                "id": "pair",
                "kind": "group",
                "children": [
                    {"id": "left", "kind": "element"},
                    {"id": "right", "kind": "element"},
                ],
            },
        ],
        spine={
            "animation": "sway",
            "origin": [60, 40],
            "loop": True,
            "bindings": [{"layerId": "pair", "bone": "root"}],
            "skeleton": {
                "skeleton": {"spine": "4.2.00"},
                "bones": [{"name": "root"}],
                "animations": {
                    "sway": {
                        "bones": {
                            "root": {
                                "rotate": [{"value": 0}, {"time": 1, "value": 45}],
                            },
                        },
                    },
                },
            },
        },
    )


class SceneValidationHttpTests(unittest.TestCase):
    def post(self, path: str, payload: dict):
        return asyncio.run(asgi_post(path, payload))

    def test_without_spine_returns_null_animation_and_no_scene(self):
        status, body = self.post("/api/scene/validate", {"scene": base_scene()})
        self.assertEqual(status, 200)
        self.assertEqual(
            body,
            {"ok": True, "animationValid": None, "warnings": []},
        )

    def test_valid_spine_compiles_once(self):
        with mock.patch("app.main.compile_motion", wraps=compile_motion) as compiled:
            status, body = self.post("/api/scene/validate", {"scene": spine_scene()})
        self.assertEqual(status, 200)
        self.assertEqual(body, {"ok": True, "animationValid": True, "warnings": []})
        compiled.assert_called_once()

    def test_warnings_are_returned_without_the_scene(self):
        scene = base_scene(
            meta={"sourceType": "json", "sourceName": "legacy.json", "warnings": ["图层已修复"]},
        )
        status, body = self.post("/api/scene/validate", {"scene": scene})
        self.assertEqual(status, 200)
        self.assertEqual(body["warnings"], ["图层已修复"])
        self.assertNotIn("scene", body)
        self.assertNotIn("elements", body)

    def test_invalid_spine_is_a_clear_400(self):
        scene = spine_scene()
        scene["spine"]["bindings"][0]["layerId"] = "missing"
        status, body = self.post("/api/scene/validate", {"scene": scene})
        self.assertEqual(status, 400)
        detail = body["detail"]
        self.assertIn("Spine", detail)
        self.assertIn("missing group", detail)

    def test_invalid_layers_and_masks_are_400(self):
        broken_layers = base_scene(
            elements=[
                {"id": "a", "type": "rectangle", "x": 30, "y": 20, "width": 10, "height": 10},
                {"id": "b", "type": "rectangle", "x": 60, "y": 20, "width": 10, "height": 10},
            ],
            layers=[{"id": "a", "kind": "element"}],
        )
        masked_other = base_scene(
            elements=[
                {
                    "id": "bad",
                    "type": "other",
                    "x": 30,
                    "y": 20,
                    "width": 10,
                    "height": 10,
                    "luaMask": {"enabled": True},
                },
            ],
        )
        for scene, expected in (
            (broken_layers, "Every element must appear exactly once"),
            (masked_other, "不支持 Lua 蒙版"),
        ):
            with self.subTest(expected=expected):
                status, body = self.post("/api/scene/validate", {"scene": scene})
                self.assertEqual(status, 400)
                self.assertIn(expected, body["detail"])

    def test_malformed_scene_fields_are_422(self):
        scene = base_scene(canvas={"width": "abc", "height": 80})
        status, body = self.post("/api/scene/validate", {"scene": scene})
        self.assertEqual(status, 422)
        self.assertEqual(body["detail"][0]["loc"][:3], ["body", "scene", "canvas"])

    def test_validation_does_not_resolve_assets_or_export(self):
        scene = base_scene(
            elements=[
                {
                    "id": "sprite",
                    "type": "image",
                    "imageAssetId": 100001,
                    "imageType": "stretch",
                    "x": 60,
                    "y": 40,
                    "width": 40,
                    "height": 40,
                },
            ],
        )
        with mock.patch("app.main.resolve_scene_image_types", side_effect=AssertionError("asset lookup")), \
                mock.patch("app.main.load_sprite_images", side_effect=AssertionError("sprite download")), \
                mock.patch("app.main.scene_to_png_bytes", side_effect=AssertionError("export")):
            status, body = self.post("/api/scene/validate", {"scene": scene})
        self.assertEqual(status, 200)
        self.assertEqual(body["animationValid"], None)


class JsonRoundTripTests(unittest.TestCase):
    def post(self, path: str, payload: dict):
        return asyncio.run(asgi_post(path, payload))

    def test_export_json_rejects_invalid_spine(self):
        scene = SceneDocumentModel.model_validate(spine_scene())
        broken = scene.model_copy(deep=True)
        broken.spine["bindings"][0]["layerId"] = "missing"

        with self.assertRaises(HTTPException) as caught:
            export_json(ExportRequest(scene=broken))
        self.assertEqual(caught.exception.status_code, 400)
        self.assertIn("missing group", caught.exception.detail)

        status, body = self.post("/api/export/json", {"scene": broken.model_dump()})
        self.assertEqual(status, 400)
        self.assertIn("missing group", body["detail"])

        # A file written by an older build or edited by hand fails with the same
        # explanation instead of an uncaught validation exception.
        with self.assertRaises(HTTPException) as imported:
            parse_json_scene(json.dumps(broken.model_dump(), ensure_ascii=False))
        self.assertEqual(imported.exception.status_code, 400)
        self.assertIn("Spine", imported.exception.detail)
        self.assertIn("missing group", imported.exception.detail)

    def test_valid_scene_survives_json_export_and_import(self):
        scene = SceneDocumentModel.model_validate(spine_scene())
        exported = export_json(ExportRequest(scene=scene)).body.decode("utf-8")
        restored = parse_json_scene(exported)
        self.assertEqual(restored.spine, scene.spine)
        self.assertEqual([element.id for element in restored.elements], ["left", "right"])

    def test_import_reports_field_errors_as_400(self):
        with self.assertRaises(HTTPException) as caught:
            parse_json_scene(json.dumps({"canvas": {"width": "abc"}, "elements": []}))
        self.assertEqual(caught.exception.status_code, 400)
        self.assertIn("JSON import validation failed", caught.exception.detail)
        self.assertIn("canvas.width", caught.exception.detail)

        status, body = self.post(
            "/api/import",
            {
                "sourceType": "json",
                "content": json.dumps({"canvas": {"width": "abc"}, "elements": []}),
            },
        )
        self.assertEqual(status, 400)
        self.assertIn("canvas.width", body["detail"])


class TextboxExportTests(unittest.TestCase):
    def textbox_scene(self, rotation: float) -> SceneDocumentModel:
        return SceneDocumentModel(
            canvas=CanvasModel(width=200, height=200),
            elements=[
                SceneElementModel(
                    id="label",
                    type="textbox",
                    x=100,
                    y=100,
                    width=40,
                    height=100,
                    rotation=rotation,
                    color="#ff0000",
                    opacity=1.0,
                    textBox=TextBoxModel(
                        text="",
                        bgColor="#ff0000",
                        bgOpacity=1.0,
                        textColor="#ffffff",
                        textOpacity=0.0,
                        outlineEnabled=False,
                        visible=True,
                    ),
                ),
            ],
        )

    def alpha_bounds(self, rotation: float):
        with Image.open(io.BytesIO(scene_to_png_bytes(self.textbox_scene(rotation)))) as image:
            return image.convert("RGBA").getchannel("A").getbbox()

    def test_text_and_background_have_independent_css_alpha(self):
        scene = self.textbox_scene(0)
        box = scene.elements[0].textBox
        box.text, box.textOpacity, box.bgOpacity = 'Title', 0.25, 0.75
        scene.elements[0].opacity = 0.25
        css = scene_to_css(scene)
        self.assertIn('color: rgba(255, 255, 255, 0.2500);', css)
        self.assertIn('background: rgba(255, 0, 0, 0.7500);', css)
        self.assertIn('  opacity: 1.0000;', css)
        restored = parse_css_scene(css).elements[0].textBox
        self.assertEqual((restored.textOpacity, restored.bgOpacity, restored.bgColor), (0.25, 0.75, '#ff0000'))

    def test_svg_preserves_one_editable_textbox_even_when_hidden(self):
        scene = self.textbox_scene(45)
        box = scene.elements[0].textBox
        box.text = 'Title'
        for visible in (True, False):
            box.visible = visible
            svg = scene_to_svg(scene)
            self.assertEqual('<text ' in svg, visible)
            self.assertEqual('<rect ' in svg, visible)
            restored = parse_svg_scene(svg)
            self.assertEqual(len(restored.elements), 1)
            self.assertEqual(restored.elements[0].textBox, box)

    def test_pure_z_rotation_rotates_textbox(self):
        upright = self.alpha_bounds(0)
        rotated = self.alpha_bounds(90)
        upright_width = upright[2] - upright[0]
        upright_height = upright[3] - upright[1]
        rotated_width = rotated[2] - rotated[0]
        rotated_height = rotated[3] - rotated[1]

        self.assertLess(upright_width, upright_height)
        self.assertGreater(rotated_width, rotated_height)
        self.assertGreater(rotated_width, 90)
        self.assertLess(rotated_height, 50)


if __name__ == "__main__":
    unittest.main()
