import io
import math
import unittest
from types import SimpleNamespace
from unittest import mock

from PIL import Image

from app import depth_clip
from app.main import SceneDocumentModel, scene_to_png_bytes


def face(**overrides):
    values = {"width": 18.0, "height": 240.0, "rotation": 0.0, "rotationX": 0.0, "rotationY": 0.0}
    values.update(overrides)
    return SimpleNamespace(**values)


def matrix(value, **transform):
    return depth_clip.local_face_matrix(value.rotation, value.rotationX, value.rotationY, **transform)


def scene_with(element):
    return SceneDocumentModel.model_validate({
        "canvas": {"width": 300, "height": 300},
        "elements": [{"id": "face", "type": "rectangle", "x": 150, "y": 150,
                      "width": 18, "height": 240, "color": "#ff0000", "zIndex": 0, **element}],
    })


def render(scene):
    return Image.open(io.BytesIO(scene_to_png_bytes(scene))).convert("RGBA")


class DepthClipGeometryTests(unittest.TestCase):
    def test_tile_die_01_cuts_one_side_at_63_depth(self):
        positive = depth_clip.element_near_clip(face(rotationX=51))
        self.assertEqual(positive.status, "partial")
        cut = max(y for _, y in positive.polygon)
        self.assertAlmostEqual(cut, 63 / math.sin(math.radians(51)), places=9)
        self.assertAlmostEqual(cut * math.cos(math.radians(51)), 51.0166, places=3)

        negative = depth_clip.element_near_clip(face(rotationX=-51))
        self.assertEqual(negative.status, "partial")
        cut = min(y for _, y in negative.polygon)
        self.assertAlmostEqual(cut, -63 / math.sin(math.radians(51)), places=9)

    def test_td01_flat_and_z_scaled_parents(self):
        child = matrix(face())
        parent_y = depth_clip.local_face_matrix(scale=(1, math.cos(math.radians(51)), 1))
        self.assertEqual(depth_clip.face_near_clip(18, 240, depth_clip.compose_spatial(parent_y, child)).status,
                         "full")
        parent_z = depth_clip.local_face_matrix(scale=(1, 1, .1))
        tilted = matrix(face(rotationX=51))
        self.assertEqual(depth_clip.face_near_clip(18, 240, depth_clip.compose_spatial(parent_z, tilted)).status,
                         "full")

    def test_eccentric_origin_and_translation(self):
        centred = depth_clip.face_near_clip(18, 240, matrix(face(rotationX=51)))
        eccentric = depth_clip.face_near_clip(
            18, 240, matrix(face(rotationX=51), origin=(0, 30)))
        self.assertGreater(max(y for _, y in eccentric.polygon), max(y for _, y in centred.polygon))
        behind = depth_clip.face_near_clip(18, 240, matrix(face(), translation=(0, 0, -100)))
        self.assertEqual(behind.status, "empty")

    def test_no_tilt_is_a_fast_full_face(self):
        self.assertEqual(depth_clip.element_near_clip(face()).status, "full")
        self.assertEqual(depth_clip.element_near_clip(face(rotation=90)).status, "full")
        self.assertEqual(depth_clip.element_near_clip(face(rotationY=180)).status, "full")


class DepthClipPngTests(unittest.TestCase):
    def test_scaled_textbox_has_the_same_screen_cut_as_the_full_height_ruler(self):
        image = render(scene_with({"type": "textbox", "rotationX": 51, "height": 120,
                                   "textBox": {"scaleY": 2, "bgColor": "#ff0000", "bgOpacity": 1}}))
        self.assertEqual(image.getpixel((150, 80))[3], 255)
        self.assertEqual(image.getpixel((150, 198))[3], 255)
        self.assertEqual(image.getpixel((150, 204))[3], 0)

    def test_tilted_rectangle_is_masked_on_the_local_face(self):
        image = render(scene_with({"rotationX": 51}))
        self.assertEqual(image.getpixel((150, 80))[:3], (255, 0, 0))
        self.assertEqual(image.getpixel((150, 190))[:3], (255, 0, 0))
        self.assertEqual(image.getpixel((150, 210))[3], 0)
        # The unclipped half still reaches its projected 75.52 units.
        self.assertEqual(image.getpixel((150, 75))[:3], (255, 0, 0))

        flipped = render(scene_with({"rotationX": -51}))
        self.assertEqual(flipped.getpixel((150, 90))[3], 0)
        self.assertEqual(flipped.getpixel((150, 110))[:3], (255, 0, 0))

    def test_tilted_sprite_uses_the_same_near_plane(self):
        scene = scene_with({"type": "image", "imageAssetId": 106001, "imageType": "basic", "rotationX": 51})
        sprite = Image.new("RGBA", (18, 240), (0, 0, 255, 255))
        with mock.patch("app.main.load_sprite_images", return_value={106001: sprite}), mock.patch('app.main.load_image_metas', return_value={}):
            image = Image.open(io.BytesIO(scene_to_png_bytes(scene))).convert("RGBA")
        self.assertEqual(image.getpixel((150, 190))[:3], (0, 0, 255))
        self.assertEqual(image.getpixel((150, 210))[3], 0)

    def test_untilted_elements_keep_their_original_pixels(self):
        image = render(scene_with({}))
        self.assertEqual(image.getpixel((150, 210))[:3], (255, 0, 0))
        self.assertEqual(image.getpixel((150, 90))[:3], (255, 0, 0))


if __name__ == "__main__":
    unittest.main()
