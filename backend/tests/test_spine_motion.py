import copy
import json
import math
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from fastapi import HTTPException
from app.main import ExportRequest, export_json, export_lua, parse_json_scene, parse_lua_scene, spine_preview


class SpineTests(unittest.TestCase):
    @unittest.skipUnless(os.environ.get('FENGARI_MODULE_PATH'), 'set FENGARI_MODULE_PATH for the Lua VM')
    def test_blender_bake_plays_in_lua(self):
        source = Path(__file__).resolve().parents[2] / 'demo' / 'sky-lens.json'
        scene = parse_json_scene(source.read_text(encoding='utf-8'))
        lua = export_lua(ExportRequest(scene=scene)).body
        self.assertEqual(parse_lua_scene(lua.decode()).spine, scene.spine)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'sky-lens.lua'
            path.write_bytes(lua)
            subprocess.run(['node', str(Path(__file__).with_name('check_layer_lua.cjs')),
                            os.environ['FENGARI_MODULE_PATH'], str(path), 'sky-lens'], check=True, timeout=30)

    def test_shuttle_setup_pivot_and_lamp_survive_lua_roundtrip(self):
        file = Path(__file__).resolve().parents[2] / 'demo' / 'shuttle-hatch.json'
        scene = parse_json_scene(file.read_text(encoding='utf-8'))
        restored = parse_lua_scene(export_lua(ExportRequest(scene=scene)).body.decode())
        self.assertEqual(restored.spine, scene.spine)
        self.assertEqual(restored.layers, scene.layers)
        clip = spine_preview(ExportRequest(scene=restored))
        self.assertEqual(clip['ids'], ['canopy', 'lamp'])
        poses = {frame[0]: frame[1] for frame in clip['frames']}
        self.assertEqual([poses[t][1][10] for t in (0, 1.1, 2.35, 3.6)], [False, True, False, False])
        a, b, c, d, tx, ty = poses[1.1][0][:6]
        self.assertAlmostEqual(math.degrees(math.atan2(b, a)), -42, places=5)
        self.assertAlmostEqual(a*69 - c*15 + tx, 69, places=5)
        self.assertAlmostEqual(b*69 - d*15 + ty, -15, places=5)

    def setUp(self):
        file = Path(__file__).resolve().parents[2] / 'demo' / 'spine-hatch.json'
        self.scene = parse_json_scene(file.read_text(encoding='utf-8'))
        self.request = ExportRequest(scene=self.scene)

    def test_hinge_and_interchange(self):
        clip = spine_preview(self.request)
        self.assertEqual(clip['ids'], ['cockpit'])
        pose = next(frame[1][0] for frame in clip['frames'] if frame[0] == .75)
        a,b,c,d,tx,ty = pose[:6]
        self.assertAlmostEqual(math.degrees(math.atan2(b,a)), -35, places=5)
        self.assertAlmostEqual(a*58-c*14+tx, 58, places=5)
        self.assertAlmostEqual(b*58-d*14+ty, -14, places=5)
        self.assertEqual(json.loads(export_json(self.request).body)['spine'],self.scene.spine)
        script = export_lua(self.request).body.decode()
        self.assertIn('function OnUpdate(dt)',script)
        self.assertEqual(parse_lua_scene(script).spine,self.scene.spine)

    def test_invalid_binding_and_constraints(self):
        self.scene.spine['bindings'][0]['layerId']='missing'
        with self.assertRaisesRegex(HTTPException,'missing group'):
            spine_preview(self.request)
        self.scene.spine['skeleton']['ik']=[{'name':'aim'}]
        with self.assertRaisesRegex(HTTPException,'ik constraints'):
            export_lua(self.request)

    def test_steps_and_slot_timelines(self):
        doc=self.scene.spine['skeleton']
        doc['slots']=[{'name':'hatch','bone':'hinge','attachment':'lid'}]
        self.scene.spine['bindings']=[{'layerId':'cockpit','slot':'hatch','attachment':'lid'}]
        clip=doc['animations']['open-close']
        clip['bones']['hinge']['rotate'][0]['curve']='stepped'
        clip['slots']={'hatch':{'attachment':[{'name':'lid'},{'time':.75}],
                                'alpha':[{'value':1},{'time':1,'value':0}]}}
        doc['events']={'opened':{'int':2}}
        clip['events']=[{'time':.75,'name':'opened'}]
        compiled=spine_preview(self.request)
        frame=next(f for f in compiled['frames'] if f[0]==.75)
        self.assertEqual(frame[2][0][:6],[1,0,0,1,0,0])
        self.assertEqual(frame[1][0][9:11],[.25,False])
        self.assertEqual(compiled['events'],[[.75,'opened',2,0,'']])

    def test_38_rotation_and_bezier(self):
        doc=copy.deepcopy(self.scene.spine['skeleton'])
        doc['skeleton']['spine']='3.8.75'
        doc['animations']['open-close']['bones']['hinge']['rotate']=[{'angle':0,'curve':.5,'c2':0,'c3':.5,'c4':1},{'time':1,'angle':60}]
        self.scene.spine['skeleton']=doc
        clip=spine_preview(self.request)
        row=next(f[1][0] for f in clip['frames'] if f[0]==.5)
        self.assertAlmostEqual(math.degrees(math.atan2(row[1],row[0])),30,places=3)

    def test_alpha_fill_uses_enabled_member_masks(self):
        from app.lua_mask import LuaMaskModel
        binding=self.scene.spine['bindings'][0]
        binding.pop('bone')
        binding.update(slot='meter',alphaTarget='fillAmount')
        self.scene.spine['skeleton']['slots']=[{'name':'meter','bone':'hinge','attachment':'bar'}]
        with self.assertRaisesRegex(HTTPException,'enable mask'):
            spine_preview(self.request)
        next(e for e in self.scene.elements if e.id=='lid').luaMask=LuaMaskModel(enabled=True,enableFill=True)
        self.assertEqual(spine_preview(self.request)['fills'],{'cockpit':['lid']})
        self.assertEqual(parse_lua_scene(export_lua(self.request).body.decode()).spine,self.scene.spine)
