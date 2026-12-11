// Execute generated Lua against the client UI contract; this is not a device test.
const fs = require('node:fs');
const {lua, lauxlib, lualib, to_luastring, to_jsstring} = require(process.argv[2]);
const source = fs.readFileSync(process.argv[3], 'utf8');
function vm(script) {
  const L = lauxlib.luaL_newstate(); lualib.luaL_openlibs(L);
  const run = code => {
    if (lauxlib.luaL_dostring(L, to_luastring(code)) !== lua.LUA_OK) throw Error(to_jsstring(lua.lua_tostring(L, -1)));
  };
  run(`
controls, errors = {}, {}
destroyed, failAt, reenter = 0, nil, false
local function detach(c)
    for i, child in ipairs(c.parent.children) do if child == c then table.remove(c.parent.children, i); break end end
end
local function control(kind, parent)
    local c = {kind=kind, alive=true, parent=parent, children={}, visible=false, active=false}
    for _, key in ipairs({'SetAnchorMin','SetAnchorMax','SetPivot','SetSizeDelta','SetLocalScale','SetLocalRotation','SetAnchoredPosition'}) do
        c[key] = function(self, ...) self[key .. 'Value'] = {...} end
    end
    function c:SetVisible(value) self.visible = value end
    function c:SetActive(value) self.active = value end
    function c:SetAsLastSibling() detach(self); table.insert(self.parent.children, self) end
    function c:SetImage(source, id) self.imageSource, self.imageId = source, id end
    function c:SetFillUnused() self.fill = 'unused' end
    function c:SetSoftEdgeWidth(x, y) self.softEdgeWidthX, self.softEdgeWidthY = x, y end
    return c
end
script = {object=control('root')}
function script:EnableUpdate(enabled) self.updating = enabled end
script.object.visible, script.object.active = true, true
game = {
    InstantiateClientUIControl=function(id, parent)
        assert(parent and parent.alive, 'parent must be a live control')
        assert(id == 11 or id == 22 or id == 33, 'template must be a root template index')
        if reenter then reenter=false; OnStart() end
        if #controls + 1 == failAt then return nil end
        local c=control(id == 33 and 'group' or (id == 22 and 'text' or 'image'), parent)
        table.insert(parent.children, c); table.insert(controls, c); return c
    end,
    DestroyClientUIControl=function(c)
        assert(c.alive, 'duplicate destroy')
        assert(#c.children == 0, 'destroy children before their parent')
        detach(c); c.alive=false; destroyed=destroyed+1
    end
}
Enum = {ImageSource={StaticReference='static', Prefab='prefab'}, ImageType={Basic='basic', Stretch='stretch'},
    ImageMaskSoftEdgeMode={Pixel='Pixel', Percentage='Percentage'},
    TextHorizontalAlignment={Left='left', Middle='center', Right='right'},
    TextVerticalAlignment={Top='top', Middle='middle', Bottom='bottom'}}
Color={FromRGBA=function(...) return {...} end}
printerr=function(message) table.insert(errors, message) end
function effective(c) return c.visible and (not c.parent or effective(c.parent)) end
`);
  run(script); return run;
}
const configured = source.replace('local IMAGE_PREFAB_ID = 0', 'local IMAGE_PREFAB_ID = 11')
  .replace('local TEXTBOX_PREFAB_ID = 0', 'local TEXTBOX_PREFAB_ID = 22').replace('local GROUP_PREFAB_ID = 0', 'local GROUP_PREFAB_ID = 33');
const run = vm(configured);
if (process.argv[4] === 'sky-lens') {
  run(`OnStart(); assert(script.updating and #errors==0, table.concat(errors,'|'))
  local iris, shell = GetPrimitiveGroup('iris'), GetPrimitiveGroup('shell')
  assert(iris and shell and iris.visible)
  local function check(t)
    local outer = iris.parent
    local sx,sy = table.unpack(outer.SetLocalScaleValue)
    assert(math.abs(sx*sy-t)<.002, 'iris scale: '..sx*sy)
  end
  check(1)
  OnUpdate(.5); assert(shell.parent.SetAnchoredPositionValue[2]>9)
  OnUpdate(46/30-.5); check(.07)
  OnUpdate(4-46/30); check(1)
  assert(math.abs(shell.parent.SetAnchoredPositionValue[2])<.01)
  OnStart(); assert(#errors==0 and #script.object.children==6,table.concat(errors,'|'))`);
  console.log('PASS: Sky Lens group transform, blink, loop and restart');
  process.exit(0);
}
run(`reenter=true; OnStart(); assert(#controls == 6 and #errors == 0, table.concat(errors, '|'))
local outer, inner = GetPrimitiveGroup('outer'), GetPrimitiveGroup('inner')
assert(outer == controls[1] and inner == controls[2])
assert(outer.parent == script.object and inner.parent == outer)
assert(outer.active and inner.active and not outer.visible and inner.visible)
local c, mask, a, text = controls[3], controls[4], controls[5], controls[6]
assert(script.object.children[1] == c and script.object.children[2] == outer)
assert(outer.children[1] == mask and outer.children[2] == inner)
assert(a.parent == mask and mask.parent == outer and text.parent == inner)
assert(a.visible and mask.visible and not text.visible)
assert(not effective(a)); outer:SetVisible(true); assert(effective(a) and not effective(text))
for _, g in ipairs({outer, inner}) do
    assert(g.SetSizeDeltaValue[1] == 200 and g.SetSizeDeltaValue[2] == 160)
    assert(g.SetAnchoredPositionValue[1] == 0 and g.SetAnchoredPositionValue[2] == 0)
end
assert(mask.SetAnchoredPositionValue[1] == 7 and mask.SetAnchoredPositionValue[2] == -9)
assert(a.SetAnchoredPositionValue[1] == -7 and a.SetAnchoredPositionValue[2] == 9)
assert(text.SetAnchorMinValue[1] == .2 and text.SetAnchorMaxValue[1] == .8 and text.SetPivotValue[1] == .25)
OnStart(); assert(destroyed == 6 and #errors == 0 and #script.object.children == 2)
OnDestroy(); assert(destroyed == 6 and GetPrimitiveGroup('outer') == nil)
`);
for (const failAt of [1, 2, 4, 6]) {
  vm(configured)(`failAt=${failAt}; OnStart(); assert(#errors==1 and destroyed==${failAt - 1}, table.concat(errors,'|')); assert(#script.object.children == 0 and GetPrimitiveGroup('outer') == nil)`);
}
vm(configured.replace('local GROUP_PREFAB_ID = 33', 'local GROUP_PREFAB_ID = 0'))('OnStart(); assert(#controls == 0 and #errors == 1)');
console.log('PASS: nested groups, own/inherited visibility, sibling order, mask/text layout, restart, reentry and partial-failure cleanup');
