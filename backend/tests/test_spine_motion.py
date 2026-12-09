import copy
import json
import math
import unittest
from pathlib import Path

from fastapi import HTTPException
from app.main import ExportRequest, export_json, export_lua, parse_json_scene, parse_lua_scene, spine_preview


class SpineTests(unittest.TestCase):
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
