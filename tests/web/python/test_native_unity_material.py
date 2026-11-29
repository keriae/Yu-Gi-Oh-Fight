import unittest
from types import SimpleNamespace as NS
from tools.web.native_unity_material import native_material_metadata, native_vertex_colors


def material(properties, tags=None, *, shader='Shader Graphs/Test', src=1, dst=0, cull=2, depth=1):
    value=lambda number,name='<noninit>':NS(name=name,val=number)
    blend=NS(srcBlend=value(src),destBlend=value(dst),srcBlendAlpha=value(1),destBlendAlpha=value(dst),blendOp=value(0),blendOpAlpha=value(0),colMask=value(15))
    state=NS(m_Name='Universal Forward',rtBlend0=blend,culling=value(cull),zWrite=value(depth))
    parsed=NS(m_Name=shader,m_PropInfo=NS(m_Props=[NS(m_Name=name,m_Type=kind,m_Description=description) for name,kind,description in properties]),
              m_SubShaders=[NS(m_Tags=NS(tags=list((tags or {}).items())),m_Passes=[NS(m_State=state)])])
    return NS(m_Shader=NS(read=lambda: NS(m_ParsedForm=parsed)))


class NativeMaterialTests(unittest.TestCase):
    def test_gpu_vertex_fetch_normalizes_color32_without_clamping_float_vertex_colors(self):
        mesh=lambda fmt:NS(m_VertexData=NS(m_Channels=[NS(format=0)]*3+[NS(format=fmt)]))
        self.assertEqual(native_vertex_colors(mesh(2),NS(m_Colors=[[0,127.5,255,255]]),float),[0,.5,1,1])
        self.assertEqual(native_vertex_colors(mesh(0),NS(m_Colors=[[0,.5,2,1]]),float),[0,.5,2,1])

    def test_avatar_fragment_clipping_is_preserved_without_inventing_an_alpha_clip_property(self):
        source=material([('_Texture2D',4,'Texture2D'),('_Hide',2,'Hide')],{'RenderType':'Opaque'},shader='Shader Graphs/AvatarShader1')
        metadata=native_material_metadata(source,{'_Hide':0},{})
        self.assertTrue(metadata['alpha_clip']);self.assertEqual(metadata['cutoff'],.5);self.assertFalse(metadata['hidden'])

    def test_premultiplication_comes_from_the_original_keyword_not_a_one_blend_factor(self):
        source=material([('_BaseMap',4,'Base Map')],{'RenderType':'Transparent'},src=1,dst=10)
        self.assertFalse(native_material_metadata(source,{}, {})['premultiplied_alpha'])
        source.m_ValidKeywords=['_ALPHAPREMULTIPLY_ON','_SURFACE_TYPE_TRANSPARENT']
        self.assertTrue(native_material_metadata(source,{}, {})['premultiplied_alpha'])

    def test_shader_declared_graph_texture_wins_over_stale_standard_texture_properties(self):
        source=material([('Texture2D_78272F5B',4,'Texture'),('_QueueOffset',2,'QueueOffset'),('unity_Lightmaps',4,'Lightmaps')],{'UniversalMaterialType':'Unlit','RenderType':'Transparent'},src=5,dst=10,cull=0,depth=0)
        metadata=native_material_metadata(source,{'_BaseMap':0,'_QueueOffset':0},{})
        self.assertEqual(metadata['texture_property'],'Texture2D_78272F5B')
        self.assertTrue(metadata['unlit']);self.assertTrue(metadata['transparent'])
        self.assertEqual((metadata['src_blend'],metadata['dst_blend'],metadata['cull'],metadata['depth_write']),(5,10,0,False))

    def test_diffuse_description_disambiguates_a_graph_with_separate_normal_and_mask_maps(self):
        source=material([('Texture2D_A',4,'Texture'),('Texture2D_B',4,'Normal Map'),('Texture2D_C',4,'Mask')])
        self.assertEqual(native_material_metadata(source,{}, {})['texture_property'],'Texture2D_A')

    def test_ambiguous_custom_graph_inputs_do_not_invent_a_primary_texture(self):
        source=material([('Texture2D_A',4,'Noise A'),('Texture2D_B',4,'Noise B')])
        self.assertIsNone(native_material_metadata(source,{}, {})['texture_property'])

    def test_forward_blending_detects_transparency_even_when_saved_shader_tags_say_opaque(self):
        source=material([('_BaseMap',4,'Base Map')],{'RenderType':'Opaque'},shader='Universal Render Pipeline/Particles/Unlit',src=5,dst=10,depth=0)
        metadata=native_material_metadata(source,{}, {})
        self.assertTrue(metadata['transparent']);self.assertTrue(metadata['unlit'])
        self.assertEqual(metadata['texture_property'],'_BaseMap')


if __name__=='__main__':unittest.main()
