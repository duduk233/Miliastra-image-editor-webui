-- Motion matrices operate in the canvas-centred, Y-up setup space of exported groups.
local outer, inner, paints, visible, lastOrder = {}, {}, {}, {}, nil
local motionTime, motionReady = 0, false

local function buildSpineGroup(id, parent, created, shown)
    if not spineBound[id] then return parent end
    local wrapper = game.InstantiateClientUIControl(GROUP_PREFAB_ID, parent)
    assert(wrapper, "Spine group template unavailable")
    table.insert(created, wrapper)
    wrapper:SetAnchorMin(.5,.5)
    wrapper:SetAnchorMax(.5,.5)
    wrapper:SetPivot(.5,.5)
    wrapper:SetSizeDelta(ROOT[3],ROOT[4])
    wrapper:SetAnchoredPosition(0,0)
    wrapper:SetLocalScale(1,1,1)
    wrapper:SetLocalRotation(0,0,0)
    wrapper:SetActive(true)
    wrapper:SetVisible(true)
    outer[id] = wrapper
    visible[id] = shown
    return wrapper
end

local function poseSpine(t)
    local frames = spineClip.frames
    local lo, hi = 1, #frames
    while lo < hi do
        local mid = math.floor((lo+hi+1)/2)
        if frames[mid][1] <= t then lo = mid else hi = mid-1 end
    end
    local a, b = frames[lo], frames[math.min(lo+1,#frames)]
    local f = b[1] > a[1] and (t-a[1])/(b[1]-a[1]) or 0
    local order = {}
    for i,id in ipairs(spineClip.ids) do
        local left, right = a[2][i], (b[3] or b[2])[i]
        local function at(k) return left[k]+f*(right[k]-left[k]) end
        local m,n,p,q = at(1),at(2),at(3),at(4)
        -- Two planar rotations around signed scales also represent inherited shear.
        local sum, diff = math.atan(n-p,m+q), math.atan(n+p,m-q)
        local u, v = math.sqrt((m+q)^2+(n-p)^2), math.sqrt((m-q)^2+(n+p)^2)
        local wrapper = outer[id]
        wrapper:SetAnchoredPosition(at(5),at(6))
        wrapper:SetLocalRotation(0,0,math.deg((sum+diff)/2))
        wrapper:SetLocalScale((u+v)/2,(u-v)/2,1)
        inner[id]:SetLocalRotation(0,0,math.deg((sum-diff)/2))
        inner[id]:SetVisible(visible[id] and left[11])
        if left[12] >= 0 then order[#order+1]={id,left[12],i} end
        local fills = spineClip.fills[id]
        if fills then
            for _,leaf in ipairs(fills) do layerControls[leaf].fillAmount=at(10) end
        end
        for _,paint in ipairs(paints[id]) do
            local c = paint.channels
            local function channel(j) return math.floor(c[j]*at(6+j)+.5) end
            local r,g,b,alpha = channel(1),channel(2),channel(3),fills and c[4] or channel(4)
            local packed = ((r*256+g)*256+b)*256+alpha
            if paint.last ~= packed then
                paint.control[paint.field]=Color.FromRGBA(r,g,b,alpha)
                paint.last=packed
            end
        end
    end
    if #order > 0 then
        table.sort(order,function(a,b) return a[2]<b[2] or (a[2]==b[2] and a[3]<b[3]) end)
        local changed = lastOrder == nil
        for i,row in ipairs(order) do if lastOrder and row[1]~=lastOrder[i][1] then changed=true end end
        if changed then
            local i=0
            for _,id in ipairs(spineSiblings) do
                local c=layerControls[id]
                if outer[id] then i=i+1; c=outer[order[i][1]] end
                if c then c:SetAsLastSibling() end
            end
            lastOrder=order
        end
    end
end

local function emitSpine(from,to)
    if type(OnSpineEvent) ~= 'function' then return end
    for _,e in ipairs(spineClip.events) do
        if from<e[1] and e[1]<=to then OnSpineEvent(e[2],e[3],e[4],e[5]) end
    end
end

local function startSpine()
    lastOrder=nil
    for _,id in ipairs(spineClip.ids) do
        inner[id]=assert(GetPrimitiveGroup(id))
        paints[id]={}
        for _,item in ipairs(spinePaints[id]) do
            local c=spineContent[item[1]]
            if c then
                for j=2,#item do
                    local field=item[j]
                    table.insert(paints[id],{control=c,field=field,channels={Color.ToRGBA(c[field])}})
                end
            end
        end
    end
    motionTime=0
    poseSpine(0)
    emitSpine(-1,0)
    motionReady=spineClip.duration>0
    script:EnableUpdate(motionReady)
end

function OnUpdate(dt)
    if not motionReady or dt<=0 then return end
    local duration=spineClip.duration
    local nextTime=motionTime+dt
    if spineClip.loop and nextTime>=duration then
        emitSpine(motionTime,duration)
        if type(OnSpineEvent)=='function' and #spineClip.events>0 then
            for _=2,math.floor(nextTime/duration) do emitSpine(-1,duration) end
        end
        nextTime=nextTime%duration
        emitSpine(-1,nextTime)
    else
        nextTime=math.min(nextTime,duration)
        emitSpine(motionTime,nextTime)
    end
    motionTime=nextTime
    poseSpine(motionTime)
    if not spineClip.loop and motionTime>=duration then motionReady=false; script:EnableUpdate(false) end
end
