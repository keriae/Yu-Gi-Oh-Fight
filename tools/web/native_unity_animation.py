"""Decode Unity's real generic Animator default clips and bake their first pose.

Coordinates remain Unity left handed. Nodes are model-world Transform nodes;
skin bind poses map mesh-local bind vertices into each bone's local space.
The browser reflects the complete model once, after native skinning.
"""
from __future__ import annotations
from bisect import bisect_right
import math
import struct
import zlib


def unwrap(value):
    return value.get('data', value) if isinstance(value, dict) else value


def quaternion(value):
    length = math.sqrt(sum(v*v for v in value))
    return [v/length for v in value] if length > 1e-12 else [0., 0., 0., 1.]


def euler_quaternion(value):
    # Unity Quaternion.Euler applies Z, X, then Y (matrix Ry * Rx * Rz).
    x,y,z=[math.radians(v)*.5 for v in value]
    sx,cx,sy,cy,sz,cz=math.sin(x),math.cos(x),math.sin(y),math.cos(y),math.sin(z),math.cos(z)
    return quaternion([cy*sx*cz+sy*cx*sz,sy*cx*cz-cy*sx*sz,
                       cy*cx*sz-sy*sx*cz,cy*cx*cz+sy*sx*sz])


def matrix(position, rotation, scale):
    x,y,z,w = quaternion(rotation)
    return [
        (1-2*(y*y+z*z))*scale[0], 2*(x*y-z*w)*scale[1], 2*(x*z+y*w)*scale[2], position[0],
        2*(x*y+z*w)*scale[0], (1-2*(x*x+z*z))*scale[1], 2*(y*z-x*w)*scale[2], position[1],
        2*(x*z-y*w)*scale[0], 2*(y*z+x*w)*scale[1], (1-2*(x*x+y*y))*scale[2], position[2],
        0.,0.,0.,1.,
    ]


def multiply(a, b):
    return [sum(a[row*4+k]*b[k*4+column] for k in range(4)) for row in range(4) for column in range(4)]


def inverse_affine(a):
    aa,bb,cc,dd,ee,ff,gg,hh,ii = a[0],a[1],a[2],a[4],a[5],a[6],a[8],a[9],a[10]
    det=aa*(ee*ii-ff*hh)-bb*(dd*ii-ff*gg)+cc*(dd*hh-ee*gg)
    if abs(det)<1e-12: raise ValueError('Non-invertible native renderer transform')
    r=[(ee*ii-ff*hh)/det,(cc*hh-bb*ii)/det,(bb*ff-cc*ee)/det,0.,
       (ff*gg-dd*ii)/det,(aa*ii-cc*gg)/det,(cc*dd-aa*ff)/det,0.,
       (dd*hh-ee*gg)/det,(bb*gg-aa*hh)/det,(aa*ee-bb*dd)/det,0.,0.,0.,0.,1.]
    for row in range(3): r[row*4+3]=-sum(r[row*4+k]*a[k*4+3] for k in range(3))
    return r


def identity(pointer):
    return pointer.read().object_reader.path_id


def sample_times(duration,rate,finite):
    """Keep the real endpoint when serializing makes adjacent times equal."""
    count=max(1,math.ceil(duration*rate))
    result=[]
    for index in range(count+1):
        time=min(duration,index/rate)
        if result and finite(time)==finite(result[-1]): result[-1]=time
        else: result.append(time)
    if result[-1]<duration:
        if finite(result[-1])==finite(duration): result[-1]=duration
        else: result.append(duration)
    return result


def component_transform(game_object):
    for component in game_object.m_Component:
        if component.component.type.name in ('Transform','RectTransform'):
            return component.component.read()
    return None


class NativeStaticIdle(ValueError):
    """The installed native default clip deliberately contains no curves."""
    def __init__(self, name):
        self.clip_name=name
        super().__init__('Native Idle has no curves: '+name)


class NativeClip:
    """Unity streamed cubic coefficients, dense samples and constant curves."""
    def __init__(self, data):
        self.name = data['m_Name']
        muscle = data.get('m_MuscleClip') or {}
        self.start = float(muscle.get('m_StartTime',0))
        self.stop = float(muscle.get('m_StopTime',0))
        self.duration = self.stop-self.start
        self.rate = float(data.get('m_SampleRate') or 60)
        clip = unwrap(muscle.get('m_Clip',{}))
        stream = clip.get('m_StreamedClip',{})
        self.stream_count = int(stream.get('curveCount',0))
        self.stream = [[] for _ in range(self.stream_count)]
        words=stream.get('data',[])
        raw=struct.pack('<%dI'%len(words),*words) if words else b''
        offset=0
        while offset<len(raw):
            time,count=struct.unpack_from('<fi',raw,offset);offset+=8
            if count<0 or offset+count*20>len(raw): raise ValueError('Invalid native streamed clip frame')
            for _ in range(count):
                index,*coefficients=struct.unpack_from('<i4f',raw,offset);offset+=20
                if index<0 or index>=self.stream_count: raise ValueError('Invalid native streamed clip curve')
                if math.isfinite(time): self.stream[index].append((time,coefficients))
        self.stream_times=[[key[0] for key in curve] for curve in self.stream]
        self.dense = clip.get('m_DenseClip',{})
        self.dense_count=int(self.dense.get('m_CurveCount',0))
        self.constant=list(clip.get('m_ConstantClip',{}).get('data',[]))
        self.count=self.stream_count+self.dense_count+len(self.constant)
        self.bindings=[]
        offset=0
        for binding in data.get('m_ClipBindingConstant',{}).get('genericBindings',[]):
            size={1:3,2:4,3:3,4:3}.get(binding['attribute'],1) if binding['typeID']==4 else 1
            self.bindings.append((binding,offset,size))
            offset+=size
        if offset!=self.count: raise ValueError(f'Native clip {self.name}: {offset} bindings != {self.count} curves (humanoid/unsupported mapping)')
        if not self.count: raise NativeStaticIdle(self.name)

    def value(self,index,time):
        if index<self.stream_count:
            curve=self.stream[index]
            if not curve: raise ValueError('Missing native streamed curve')
            key=curve[max(0,bisect_right(self.stream_times[index],time)-1)]
            if key[0]<-1e20: return key[1][3] # Unity's default-value sentinel, before first finite key.
            dt=max(0.,time-key[0]); a,b,c,d=key[1]
            return ((a*dt+b)*dt+c)*dt+d
        index-=self.stream_count
        if index<self.dense_count:
            dense=self.dense; samples=dense.get('m_SampleArray',[])
            frame=max(0.,(time-float(dense.get('m_BeginTime',0)))*float(dense.get('m_SampleRate') or self.rate))
            first=min(int(frame),int(dense.get('m_FrameCount',0))-1); last=min(first+1,int(dense.get('m_FrameCount',0))-1)
            mix=min(1.,frame-first)
            return samples[first*self.dense_count+index]*(1-mix)+samples[last*self.dense_count+index]*mix
        return self.constant[index-self.dense_count]

    def sample(self,offset,size,time):
        return [self.value(offset+i,time) for i in range(size)]


class NativeIdle:
    def __init__(self, env, *, allow_partial=False):
        self.warnings=[]
        self.transforms={o.path_id:o.read() for o in env.objects if o.type.name in ('Transform','RectTransform')}
        self.node_ids={key:i for i,key in enumerate(self.transforms)}
        self.poses={key:{'name':t.m_GameObject.read().m_Name,
                         'position':[getattr(t.m_LocalPosition,c) for c in 'xyz'],
                         'rotation':[getattr(t.m_LocalRotation,c) for c in 'xyzw'],
                         'scale':[getattr(t.m_LocalScale,c) for c in 'xyz']} for key,t in self.transforms.items()}
        self.active={key:bool(t.m_GameObject.read().m_IsActive) for key,t in self.transforms.items()}
        self.blend_values={}
        self.blend_bindings={}
        self.material_values={}
        self.renderer_enabled={}
        self.visibility_bindings={}
        self.sources=[]
        self.tracks=[]
        self.bindings=[]
        self.worlds={}
        for obj in env.objects:
            if obj.type.name!='Animator': continue
            animator=obj.read()
            if not animator.m_Enabled or not animator.m_Controller: continue
            root=component_transform(animator.m_GameObject.read())
            if root is None: continue
            current=root
            enabled=True
            while current is not None:
                if not current.m_GameObject.read().m_IsActive: enabled=False;break
                current=current.m_Father.read() if current.m_Father else None
            if not enabled: continue
            paths={}
            def visit(transform,path=''):
                paths[zlib.crc32(path.encode('utf-8'))]=transform.object_reader.path_id
                for pointer in transform.m_Children:
                    child=pointer.read();name=child.m_GameObject.read().m_Name
                    visit(child,path+'/'+name if path else name)
            visit(root)
            controller=animator.m_Controller.read_typetree()
            native=controller['m_Controller'];tos=dict(controller.get('m_TOS',[]));clips=controller.get('m_AnimationClips',[])
            for layer_index,raw_layer in enumerate(native['m_LayerArray']):
                layer=unwrap(raw_layer)
                if layer_index and float(layer.get('m_DefaultWeight',0))==0: continue
                if int(layer.get('(int&)m_LayerBlendingMode',0))!=0:
                    if not allow_partial: raise ValueError('Native additive default animation layer needs conversion')
                    self.warnings.append({'layer':layer_index,'reason':'native-additive-layer-not-converted'});continue
                if layer_index and float(layer.get('m_DefaultWeight',1))!=1:
                    if not allow_partial: raise ValueError('Native partial-weight default animation layer needs conversion')
                    self.warnings.append({'layer':layer_index,'reason':'native-partial-weight-layer-not-converted'});continue
                sm=unwrap(native['m_StateMachineArray'][layer['m_StateMachineIndex']])
                if not sm.get('m_StateConstantArray'): continue
                state=unwrap(sm['m_StateConstantArray'][sm['m_DefaultState']])
                entry_state=tos.get(state['m_NameID'],str(state['m_NameID']))
                transition_path=[];seen_states={sm['m_DefaultState']}
                # A native entry motion may unconditionally settle into the
                # looping idle. Follow only explicit exit-time transitions.
                while not state.get('m_Loop',False):
                    transitions=[unwrap(t) for t in state.get('m_TransitionConstantArray',[])]
                    transitions=[t for t in transitions if not t.get('m_ConditionConstantArray') and t.get('m_HasExitTime')]
                    if len(transitions)!=1: break
                    transition=transitions[0];destination=int(transition['m_DestinationState'])
                    if destination in seen_states or not 0<=destination<len(sm['m_StateConstantArray']): break
                    seen_states.add(destination)
                    transition_path.append({'from':tos.get(state['m_NameID'],str(state['m_NameID'])),
                                            'exit_time':transition.get('m_ExitTime'),
                                            'transition_duration':transition.get('m_TransitionDuration')})
                    state=unwrap(sm['m_StateConstantArray'][destination])
                trees=state.get('m_BlendTreeConstantArray',[])
                tree_index=min(int(layer.get('m_StateMachineSynchronizedLayerIndex',layer_index)),len(trees)-1)
                if tree_index<0: continue
                tree=unwrap(trees[tree_index]);nodes=[unwrap(n) for n in tree['m_NodeArray']]
                leaves=[n for n in nodes if not n.get('m_ChildIndices') and n.get('m_ClipID',-1)>=0]
                if len(leaves)!=1: raise ValueError('Native default blend tree needs parameter evaluation')
                clip_index=int(leaves[0]['m_ClipID'])
                if clip_index>=len(clips): raise ValueError('Native animation clip index missing')
                try: clip=NativeClip(animator.m_Controller.read().m_AnimationClips[clip_index].read_typetree())
                except NativeStaticIdle as empty:
                    if not allow_partial: raise
                    self.warnings.append({'layer':layer_index,'clip':empty.clip_name,'reason':'native-default-clip-has-no-curves'});continue
                self.sources.append({'name':clip.name,'state':tos.get(state['m_NameID'],str(state['m_NameID'])),
                                     'default_state':entry_state,'transition_path':transition_path,'loop':bool(state.get('m_Loop',False)),
                                     'layer':layer_index,'duration':clip.duration,'sample_rate':clip.rate,
                                     'streamed_curves':clip.stream_count,'dense_curves':clip.dense_count,'constant_curves':len(clip.constant)})
                for binding,offset,size in clip.bindings:
                    node=paths.get(binding['path'])
                    if node is None:
                        if not allow_partial: raise ValueError(f'Unresolved native animation path {binding["path"]}: {clip.name}')
                        # Unity also leaves an absent binding target unchanged.
                        # Keep source geometry, while preserving the unresolved
                        # path so partial static field previews remain auditable.
                        self.warnings.append({'clip':clip.name,'path':binding['path'],'type':binding['typeID'],'reason':'native-binding-target-not-installed'});continue
                    value=clip.sample(offset,size,clip.start)
                    if binding['typeID']==4 and binding['attribute'] in (1,2,3):
                        prop={1:'position',2:'rotation',3:'scale'}[binding['attribute']]
                        if prop=='rotation': value=quaternion(value)
                        self.poses[node][prop]=value
                        self.bindings.append((node,prop,clip,offset,size,False))
                    elif binding['typeID']==4 and binding['attribute']==4:
                        self.poses[node]['rotation']=euler_quaternion(value)
                        self.bindings.append((node,'rotation',clip,offset,size,True))
                    elif binding['typeID']==1:
                        self.active[node]=bool(value[0]>.5)
                        self.visibility_bindings[(node,'active')]=(clip,offset)
                    elif binding['typeID'] in (23,25,137) and binding['attribute']==zlib.crc32(b'm_Enabled'):
                        self.renderer_enabled[node]=bool(value[0]>.5)
                        self.visibility_bindings[(node,'enabled')]=(clip,offset)
                    elif binding['typeID']==137 and binding.get('customType')==20:
                        self.blend_values[(node,binding['attribute'])]=value[0]
                        self.blend_bindings[(node,binding['attribute'])]=(clip,offset)
                    elif binding.get('customType')==22:
                        attribute=binding['attribute']
                        self.material_values.setdefault(node,{}).setdefault(attribute&0x0fffffff,{})[attribute>>28]=value[0]
                    # Material, particle and shader properties remain native metadata;
                    # they never substitute generated motion for unsupported effects.
        if not self.sources: raise ValueError('No native Animator default clip')
        # The base layer is the Animator's looping motion; auxiliary layers
        # may contain a longer constant visibility clip and do not extend it.
        self.duration=self.sources[0]['duration']
        self.rate=min(60.,max(source['sample_rate'] for source in self.sources))

    def world(self,key):
        if key in self.worlds: return self.worlds[key]
        pose=self.poses[key];local=matrix(pose['position'],pose['rotation'],pose['scale']);father=self.transforms[key].m_Father
        if father:
            parent=identity(father)
            if parent not in self.transforms: raise ValueError('External native parent Transform missing')
            local=multiply(self.world(parent),local)
        self.worlds[key]=local
        return local

    def chain(self,transform):
        result=[];seen=set()
        while transform is not None and transform.object_reader.path_id not in seen:
            key=transform.object_reader.path_id;seen.add(key)
            if not self.active[key]: return None
            result.append(self.poses[key])
            transform=transform.m_Father.read() if transform.m_Father else None
        return list(reversed(result))

    def export(self,finite):
        nodes=[]
        for key,transform in self.transforms.items():
            parent=identity(transform.m_Father) if transform.m_Father else None
            nodes.append({**{k:([finite(x) for x in v] if isinstance(v,list) else v) for k,v in self.poses[key].items()},
                          'parent':self.node_ids[parent] if parent is not None else None})
        tracks=[]
        # Layers with a duplicate property use the final override, as Unity does.
        final={(node,prop):(clip,offset,size,euler) for node,prop,clip,offset,size,euler in self.bindings}
        for (node,prop),(clip,offset,size,euler) in final.items():
            if offset>=clip.stream_count+clip.dense_count: continue
            times=sample_times(clip.duration,self.rate,finite)
            rows=[clip.sample(offset,size,clip.start+t) for t in times]
            if prop=='rotation':
                rows=[euler_quaternion(row) if euler else quaternion(row) for row in rows]
                for i in range(1,len(rows)):
                    if sum(a*b for a,b in zip(rows[i-1],rows[i]))<0: rows[i]=[-v for v in rows[i]]
            if all(max(abs(a-b) for a,b in zip(rows[0],row))<1e-7 for row in rows[1:]): continue
            tracks.append({'node':self.node_ids[node],'property':prop,'times':[finite(t) for t in times],
                           'values':[finite(v) for row in rows for v in row]})
        return {'name':self.sources[0]['name'],'duration':finite(self.duration),'sample_rate':self.rate,'loop':self.sources[0]['loop'],
                'coordinate_system':'unity-left-handed','skin_space':'bone-world-times-native-bindpose',
                'nodes':nodes,'tracks':tracks,'sources':self.sources}

    def morphs(self,renderer,handler,mesh,finite,mesh_index):
        transform=component_transform(renderer.m_GameObject.read());key=transform.object_reader.path_id
        shapes=mesh.m_Shapes;channels=getattr(shapes,'channels',[])
        native_weights=list(getattr(renderer,'m_BlendShapeWeights',[]) or [])
        result=[];weights=[];tracks=[]
        for channel_index,channel in enumerate(channels):
            if channel.frameCount!=1: raise ValueError('Native multi-frame blend shape needs conversion')
            frame=channel.frameIndex;shape=shapes.shapes[frame];full=shapes.fullWeights[frame]
            if not full: raise ValueError('Native blendshape frame has zero full weight')
            positions=[0.]*(len(handler.m_Vertices)*3)
            normals=[0.]*(len(handler.m_Vertices)*3) if shape.hasNormals else []
            for delta in shapes.vertices[shape.firstVertex:shape.firstVertex+shape.vertexCount]:
                for i,c in enumerate('xyz'):
                    positions[delta.index*3+i]=finite(getattr(delta.vertex,c))
                    if normals: normals[delta.index*3+i]=finite(getattr(delta.normal,c))
            target={'name':channel.name,'positions':positions}
            if normals: target['normals']=normals
            result.append(target)
            initial=self.blend_values.get((key,channel.nameHash),native_weights[channel_index] if channel_index<len(native_weights) else 0.)/full
            weights.append(finite(initial))
            binding=self.blend_bindings.get((key,channel.nameHash))
            if binding:
                clip,offset=binding
                if offset>=clip.stream_count+clip.dense_count: continue
                times=sample_times(clip.duration,self.rate,finite)
                values=[clip.value(offset,clip.start+t)/full for t in times]
                if all(abs(v-values[0])<1e-7 for v in values[1:]): continue
                tracks.append({'mesh':mesh_index,'morph':channel_index,'times':[finite(t) for t in times],'values':[finite(v) for v in values]})
        return result,weights,tracks

    def bake(self,renderer,handler,mesh,finite):
        transform=component_transform(renderer.m_GameObject.read());key=transform.object_reader.path_id
        positions=[list(row[:3]) for row in handler.m_Vertices]
        normals=[list(row[:3]) for row in (handler.m_Normals or [])]
        shapes=mesh.m_Shapes
        channels=shapes.channels if hasattr(shapes,'channels') else []
        native_weights=list(getattr(renderer,'m_BlendShapeWeights',[]) or [])
        for channel_index,channel in enumerate(channels):
            weight=self.blend_values.get((key,channel.nameHash),native_weights[channel_index] if channel_index<len(native_weights) else 0.)
            if abs(weight)<1e-8: continue
            if channel.frameCount!=1: raise ValueError('Native multi-frame blend shape needs conversion')
            frame_index=channel.frameIndex;shape=shapes.shapes[frame_index]
            full=shapes.fullWeights[frame_index];factor=weight/full if full else 0.
            for delta in shapes.vertices[shape.firstVertex:shape.firstVertex+shape.vertexCount]:
                index=delta.index
                for i,c in enumerate('xyz'):
                    positions[index][i]+=getattr(delta.vertex,c)*factor
                    if normals and shape.hasNormals: normals[index][i]+=getattr(delta.normal,c)*factor
        bones=list(getattr(renderer,'m_Bones',[]) or [])
        weights=handler.m_BoneWeights;indices=handler.m_BoneIndices
        if not bones or not weights or not indices: return positions,normals,None
        if len(bones)!=len(mesh.m_BindPose): raise ValueError('Native bones and bind poses differ')
        native_bind=[[getattr(bind,f'e{row}{column}') for row in range(4) for column in range(4)] for bind in mesh.m_BindPose]
        renderer_inverse=inverse_affine(self.world(key))
        skin_matrices=[multiply(renderer_inverse,multiply(self.world(identity(bone)),bind)) for bone,bind in zip(bones,native_bind)]
        baked_positions=[];baked_normals=[]
        for vertex_index,position in enumerate(positions):
            p=[0.,0.,0.];n=[0.,0.,0.];normal=normals[vertex_index] if normals else None
            for bone_index,weight in zip(indices[vertex_index],weights[vertex_index]):
                if not weight: continue
                skin=skin_matrices[bone_index]
                for row in range(3):
                    p[row]+=weight*(sum(skin[row*4+i]*position[i] for i in range(3))+skin[row*4+3])
                    if normal is not None: n[row]+=weight*sum(skin[row*4+i]*normal[i] for i in range(3))
            baked_positions.append(p)
            if normal is not None:
                length=math.sqrt(sum(v*v for v in n));baked_normals.append([v/length for v in n] if length>1e-12 else normal)
        flatten=lambda values,size:[finite(v) for row in values for v in row[:size]]
        skin={'bone_nodes':[self.node_ids[identity(bone)] for bone in bones],
              'inverse_bind_matrices':[[finite(bind[row*4+column]) for column in range(4) for row in range(4)] for bind in native_bind],
              # Morphs are applied by the viewer before skinning. Schema-1
              # positions above already contain the genuine first-frame shape.
              'positions':flatten(handler.m_Vertices,3),'normals':flatten(handler.m_Normals or [],3),
              'weights':[finite(row[i] if i<len(row) else 0.) for row in weights for i in range(4)],
              'indices':[int(row[i] if i<len(row) else 0) for row in indices for i in range(4)]}
        return baked_positions,baked_normals,skin
