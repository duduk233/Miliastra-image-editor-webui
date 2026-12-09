"""Compile a Spine layer binding into sampled affine poses shared by the web and Lua players."""
import bisect
import math
import re

from .scene_layers import walk_layers


def require(condition, message):
    if not condition:
        raise ValueError(f"Spine: {message}")


def number(value):
    require(type(value) in (int, float) and math.isfinite(value) and abs(value) <= 1e9, f"invalid number {value!r}")
    return value


def indexed(rows, label):
    result = {}
    for row in rows:
        name = row['name']
        require(isinstance(name, str) and name and name not in result, f"invalid or duplicate {label}: {name}")
        result[name] = row
    return result


def rgba(value, channels=4):
    require(isinstance(value, str) and re.fullmatch('[a-fA-F0-9]{%d}' % (channels * 2), value), f"invalid color {value}")
    return [int(value[i:i + 2], 16) / 255 for i in range(0, len(value), 2)]


def multiply(l, r):
    a, b, c, d, x, y = l
    e, f, g, h, u, v = r
    return (a*e+c*f, b*e+d*f, a*g+c*h, b*g+d*h, a*u+c*v+x, b*u+d*v+y)


def inverse(m):
    a, b, c, d, x, y = m
    det = a*d-b*c
    require(abs(det) > 1e-12, 'bound bone has a singular setup transform')
    return (d/det, -b/det, -c/det, a/det, (c*y-d*x)/det, (b*x-a*y)/det)


def curve_value(t, a, b, t0, t1, controls):
    if not controls:
        return a + (b-a)*(t-t0)/(t1-t0)
    cx, cy, dx, dy = controls
    def cubic(p, start, c1, c2, end):
        q = 1-p
        return q*q*q*start + 3*q*q*p*c1 + 3*q*p*p*c2 + p*p*p*end
    lo, hi = 0., 1.
    for _ in range(20):
        mid = (lo+hi)/2
        if cubic(mid, t0, cx, dx, t1) < t:
            lo = mid
        else:
            hi = mid
    return cubic((lo+hi)/2, a, cy, dy, b)


class Track:
    def __init__(self, frames, read, old):
        require(isinstance(frames, list) and frames, 'empty or invalid timeline')
        self.times = [number(f.get('time', 0)) for f in frames]
        require(self.times[0] >= 0 and all(a < b for a, b in zip(self.times, self.times[1:])), 'timeline keys must increase')
        self.values = [read(f) for f in frames]
        self.curves = []
        for i, f in enumerate(frames[:-1]):
            curve = f.get('curve', 'linear')
            if curve in ('linear','stepped'):
                self.curves.append(curve)
                continue
            t0, t1 = self.times[i:i+2]
            start, end = self.values[i:i+2]
            if old:
                if type(curve) in (int,float):
                    curve = [curve, f.get('c2',0), f.get('c3',1), f.get('c4',1)]
                require(isinstance(curve,list) and len(curve)==4, 'invalid 3.8 Bezier')
                x1,y1,x2,y2 = map(number,curve)
                controls = [[t0+x1*(t1-t0), a+y1*(b-a), t0+x2*(t1-t0), a+y2*(b-a)] for a,b in zip(start,end)]
            else:
                require(isinstance(curve,list) and len(curve)==4*len(start), 'invalid 4.2 Bezier control count')
                controls = [list(map(number, curve[n:n+4])) for n in range(0,len(curve),4)]
            self.curves.append(controls)

    def at(self, t):
        i = bisect.bisect_right(self.times, t)-1
        if i < 0:
            return None
        if i == len(self.curves) or self.curves[i] == 'stepped' or t == self.times[i]:
            return self.values[i]
        curve = self.curves[i]
        return [curve_value(t,a,b,self.times[i],self.times[i+1],None if curve=='linear' else curve[j])
                for j,(a,b) in enumerate(zip(self.values[i],self.values[i+1]))]


def world(bones, tracks, t, origin):
    result = {}
    for name, bone in bones.items():
        values = {key:number(bone.get(key,default)) for key,default in
                  [('x',0),('y',0),('rotation',0),('scaleX',1),('scaleY',1),('shearX',0),('shearY',0)]}
        for fields, track in tracks.get(name, []):
            sample = track.at(t)
            if sample is not None:
                for field, value in zip(fields, sample):
                    values[field] = values[field]*value if field.startswith('scale') else values[field]+value
        xangle = math.radians(values['rotation']+values['shearX'])
        yangle = math.radians(90+values['rotation']+values['shearY'])
        m = (math.cos(xangle)*values['scaleX'], math.sin(xangle)*values['scaleX'],
             math.cos(yangle)*values['scaleY'], math.sin(yangle)*values['scaleY'],values['x'],values['y'])
        result[name] = multiply(result[bone['parent']] if 'parent' in bone else origin,m)
    return result


def discrete(frames, t, default):
    return next((v for at,v in reversed(frames) if at <= t), default)


def draw_order(slots, offsets):
    order = [None]*len(slots)
    moved = set()
    for offset in offsets:
        slot = offset['slot']
        require(slot in slots and slot not in moved and type(offset['offset']) is int, f'invalid draw order: {slot}')
        dest = slots.index(slot)+offset['offset']
        require(0<=dest<len(slots) and order[dest] is None, 'invalid draw order offset')
        order[dest] = slot
        moved.add(slot)
    rest = iter(s for s in slots if s not in moved)
    return [s if s is not None else next(rest) for s in order]


def compile_motion(config, layers, width, height, elements=()):
    try:
        return _compile(config,layers,width,height,elements)
    except (KeyError, TypeError, AttributeError, IndexError, OverflowError) as exc:
        raise ValueError(f'Spine: invalid skeleton, binding or timeline ({exc})') from exc


def _compile(config, layers, width, height, elements):
    doc = config['skeleton']; version = doc['skeleton']['spine']
    require(re.fullmatch(r'(3\.8|4\.2)(\.\d+)?',version), f'unsupported version {version}; expected 3.8 or 4.2')
    old = version.startswith('3.8')
    bones = indexed(doc['bones'],'bone'); slots = indexed(doc.get('slots',[]),'slot')
    require(0<len(bones)<=256 and len(slots)<=512, 'skeleton size limit')
    known = set()
    for name,b in bones.items():
        require('parent' not in b or b['parent'] in known,f'{name}: missing or unordered parent')
        known.add(name)
        require(b.get('inherit',b.get('transform','normal'))=='normal' and not b.get('skin'),f'{name}: unsupported bone inheritance or skin bone')
    for s in slots.values():
        require(s['bone'] in bones and s.get('blend','normal')=='normal' and not s.get('dark'), f"{s['name']}: unknown bone or unsupported blend/two-color tint")
    for key in ('ik','path','transform','physics'):
        require(not doc.get(key), f'{key} constraints require baking to bone keys')
    skins = doc.get('skins',[])
    require(isinstance(skins,list), 'expected 3.8 or 4.2 array of skins')
    for skin in skins:
        for attachments in skin.get('attachments',{}).values():
            for key,item in attachments.items():
                require(item.get('type','region')=='region' and not item.get('sequence'), f'{key}: bake mesh/path/clipping/sequence to qx layers first')

    groups = {}
    for node,parent,_,_ in walk_layers(layers):
        if node['kind']=='group':
            require(node['id'] not in groups, 'duplicate group id')
            groups[node['id']] = (node,parent)
    bindings = config['bindings']; ids = []; targets = []; parent_ids = set()
    require(isinstance(bindings,list) and 0<len(bindings)<=256,'bind at least one existing layer group')
    for binding in bindings:
        layer = binding['layerId']; slot = binding.get('slot')
        require((slot is None) == ('bone' in binding), 'specify exactly one bone or slot')
        require(slot is None or slot in slots, f'unknown slot: {slot}')
        bone = slots[slot]['bone'] if slot is not None else binding['bone']
        require(bone in bones and layer in groups and layer not in ids, f'unknown bone, missing group or duplicate binding: {layer}')
        require('attachment' not in binding or (slot is not None and isinstance(binding['attachment'],str)), 'attachment binding needs a slot')
        require(binding.get('alphaTarget','opacity')=='opacity' or (binding.get('alphaTarget')=='fillAmount' and slot is not None),'fillAmount requires a slot')
        ids.append(layer); targets.append((bone,slot,binding)); parent_ids.add(groups[layer][1])
    for layer in ids:
        parent = groups[layer][1]
        while parent:
            require(parent not in ids,f'nested bound groups would transform twice: {layer}')
            parent = groups[parent][1]
    ox,oy = config.get('origin',[width/2,height/2]); scale = number(config.get('scale',1))
    require(scale>0,'scale must be positive')
    origin = (scale,0,0,scale,number(ox)-width/2,height/2-number(oy))
    rest = world(bones,{},0,origin); inv = {b:inverse(rest[b]) for b,_,_ in targets}
    clips = doc['animations']; name = config['animation']; require(isinstance(clips,dict) and name in clips,f'unknown animation {name}')
    require(type(config.get('loop',True)) is bool,'loop must be boolean')
    anim = clips[name]; times = {0.}; tracks = {}; colors = {}; switches = {}; orders = []; events = []
    unsupported = set(anim)-{'bones','slots','drawOrder','draworder','events'}
    require(not unsupported, f'unsupported timelines: {sorted(unsupported)}')
    axes = {'rotate':(['rotation'],['angle' if old else 'value']), 'translate':(['x','y'],['x','y']),
            'scale':(['scaleX','scaleY'],['x','y']), 'shear':(['shearX','shearY'],['x','y'])}
    if not old:
        for kind in ('translate','scale','shear'):
            for i,suffix in enumerate('xy'):
                axes[kind+suffix] = ([axes[kind][0][i]],['value'])
    for bone, lanes in anim.get('bones',{}).items():
        require(bone in bones,f'unknown animated bone {bone}'); seen = set()
        for kind,keys in lanes.items():
            require(kind in axes,f'unsupported bone timeline {kind}'); fields,props = axes[kind]
            require(not seen.intersection(fields),f'duplicate bone property {bone}/{kind}'); seen.update(fields)
            track = Track(keys,lambda f:[number(f.get(p,1 if kind.startswith('scale') else 0)) for p in props],old)
            times.update(track.times); tracks.setdefault(bone,[]).append((fields,track))
    def steps(keys, read):
        values = [(number(f.get('time',0)),read(f)) for f in keys]
        require(all(at>=0 for at,_ in values) and all(a[0]<=b[0] for a,b in zip(values,values[1:])), 'invalid discrete key times')
        times.update(at for at,_ in values); return values
    for slot,lanes in anim.get('slots',{}).items():
        require(slot in slots,f'unknown animated slot {slot}')
        for kind,keys in lanes.items():
            if kind=='attachment':
                switches[slot] = steps(keys,lambda f:f.get('name'))
            else:
                require(kind in ('color','rgba','rgb','alpha'), f'unsupported slot timeline {kind}')
                track = Track(keys,lambda f:[number(f.get('value',0))] if kind=='alpha' else rgba(f['color'],3 if kind=='rgb' else 4),old)
                colors.setdefault(slot,[]).append((kind,track)); times.update(track.times)
    for slot,keys in switches.items():
        variants = {b.get('attachment') for _,s,b in targets if s==slot}
        names = {v for _,v in keys if v is not None} | ({slots[slot]['attachment']} if slots[slot].get('attachment') else set())
        require(None not in variants or len(names)<=1,f'{slot}: name the attachment for each variant: {names}')
    order_keys = anim.get('drawOrder',anim.get('draworder',[]))
    if order_keys:
        require(len(parent_ids)==1 and all(s is not None for _,s,_ in targets),'draw order requires sibling slot bindings')
        orders = steps(order_keys,lambda f:draw_order(list(slots),f.get('offsets',[])))
    for at,event in steps(anim.get('events',[]),lambda f:f):
        require(isinstance(event['name'],str),'invalid event name')
        info = {**doc.get('events',{}).get(event['name'],{}),**event}
        events.append([at,event['name'],number(info.get('int',0)),number(info.get('float',0)),str(info.get('string',''))])
    duration = max(times); count = math.ceil(duration*60)
    require(duration<=600 and (len(times)+count+1)*(len(bones)+len(bindings))<=300000,'animation exceeds sampling budget')
    samples = sorted(times | {i/60 for i in range(count)})
    def frame(t):
        matrices = world(bones,tracks,t,origin); rows = []
        order = discrete(orders,t,list(slots)) if orders else []
        for bone,slot,binding in targets:
            m = multiply(matrices[bone],inv[bone]); require(all(math.isfinite(n) and abs(n)<1e12 for n in m),'transform out of range')
            if 'offset' in binding:
                ox,oy=map(number,binding['offset']); oy=-oy
                a,b,c,d,x,y=m
                m=(a,b,c,d,x+ox-a*ox-c*oy,y+oy-b*ox-d*oy)
            tint = rgba(slots[slot].get('color','ffffffff')) if slot is not None else [1.,1.,1.,1.]
            for kind,track in colors.get(slot,[]):
                value = track.at(t)
                if value is not None:
                    if kind=='alpha': tint[3] = value[0]
                    else: tint[:len(value)] = value
            attachment = discrete(switches.get(slot,[]),t,slots[slot].get('attachment') if slot is not None else None)
            visible = ('attachment' not in binding or binding['attachment']==attachment) and (slot is None or attachment is not None)
            rows.append([*[round(n,8) for n in m],*[round(min(1,max(0,n)),6) for n in tint],visible,order.index(slot) if orders else -1])
        return rows
    # Store the left limit only at discontinuities. A stepped key never starts blending a frame early.
    frames=[]
    for t in samples:
        right=frame(t); left=frame(math.nextafter(t,-math.inf)) if t in times and t>0 else right
        discontinuous=any(any(abs(a-b)>1e-5 for a,b in zip(l[:10],r[:10])) for l,r in zip(left,right))
        frames.append([t,right,left] if discontinuous else [t,right])
    fills = {}
    fillable = {e['id'] for e in elements if (mask:=e.get('luaMask')) and mask.get('enabled') and mask.get('enableFill') and mask.get('fillType','horizontal')!='unused'}
    for _,_,binding in targets:
        if binding.get('alphaTarget')=='fillAmount':
            id_ = binding['layerId']
            fills[id_] = [n['id'] for n,_,_,_ in walk_layers(groups[id_][0]['children']) if n['id'] in fillable]
            require(fills[id_],f'{id_}: enable mask and progress fill on at least one member')
    return {'ids':ids,'duration':duration,'loop':config.get('loop',True),'frames':frames,'events':events,'fills':fills}
