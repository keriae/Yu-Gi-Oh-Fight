"""Source-independent regression tests for Unity's native curve mathematics."""
import math
import struct
import unittest
from tools.web.native_unity_animation import NativeClip, euler_quaternion, inverse_affine, matrix, multiply, sample_times


def words(data):
    return list(struct.unpack('<%dI' % (len(data)//4),data))


def clip(stream,stream_count=1,dense=None,constants=(),bindings=2):
    return NativeClip({'m_Name':'native-fixture','m_SampleRate':60,
        'm_MuscleClip':{'m_StartTime':0.,'m_StopTime':2.,'m_Clip':{'data':{
            'm_StreamedClip':{'curveCount':stream_count,'data':words(stream)},
            'm_DenseClip':dense or {},'m_ConstantClip':{'data':list(constants)}}}},
        'm_ClipBindingConstant':{'genericBindings':[{'typeID':1,'attribute':2086281974,'path':i} for i in range(bindings)]}})


class NativeCurveTests(unittest.TestCase):
    def test_unity_default_sentinel_before_first_key(self):
        raw=struct.pack('<fii4f',-3.402823466e38,1,0,0,0,0,.75)
        raw+=struct.pack('<fii4f',.65,1,0,1,-2,3,4)
        raw+=struct.pack('<fi',math.inf,0)
        native=clip(raw,constants=[9.])
        self.assertAlmostEqual(native.value(0,0),.75)
        self.assertAlmostEqual(native.value(0,.5),.75)
        self.assertAlmostEqual(native.value(1,1.1),9.)

    def test_streamed_polynomial_uses_elapsed_key_time(self):
        raw=struct.pack('<fii4f',.5,1,0,1,-2,3,4)
        native=clip(raw,constants=[9.])
        self.assertAlmostEqual(native.value(0,1.),5.125)
        self.assertAlmostEqual(native.value(0,1.5),6.)

    def test_dense_frame_interpolation_and_end_clamp(self):
        dense={'m_FrameCount':3,'m_CurveCount':1,'m_SampleRate':2.,'m_BeginTime':.5,'m_SampleArray':[10.,20.,30.]}
        native=clip(b'',stream_count=0,dense=dense,bindings=1)
        self.assertEqual(native.value(0,0),10.)
        self.assertEqual(native.value(0,.75),15.)
        self.assertEqual(native.value(0,3.),30.)

    def test_rejects_missing_scalar_mapping(self):
        with self.assertRaisesRegex(ValueError,'bindings'):
            clip(b'',stream_count=0,constants=[1.],bindings=2)

    def test_unity_euler_uses_y_times_x_times_z(self):
        result=matrix([0,0,0],euler_quaternion([90,90,0]),[1,1,1])
        expected=[0,1,0,0, 0,0,-1,0, -1,0,0,0, 0,0,0,1]
        for actual,wanted in zip(result,expected): self.assertAlmostEqual(actual,wanted,places=7)

    def test_affine_inverse_restores_scaled_native_transform(self):
        transform=matrix([3,-2,6],euler_quaternion([23,45,81]),[2,.5,1.7])
        restored=multiply(inverse_affine(transform),transform)
        for i,actual in enumerate(restored): self.assertAlmostEqual(actual,1. if i%5==0 else 0.,places=7)

    def test_rounded_sample_times_keep_real_native_endpoint(self):
        duration=1.6666667461395264
        times=sample_times(duration,60,lambda value:round(value,7))
        self.assertEqual(times[-1],duration)
        serialized=[round(value,7) for value in times]
        self.assertTrue(all(a<b for a,b in zip(serialized,serialized[1:])))


if __name__=='__main__': unittest.main()
