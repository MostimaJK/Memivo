import unittest
from album.appearance import rank

class AppearanceTest(unittest.TestCase):
    def test_event_ambiguity_and_human_confirmation(self):
        def photo(path,faces=(),day='2026-07-01',refs=()):
            return dict(path=path,faces=list(faces),captured_at=day,references=list(refs))
        def body(box,vec):return dict(bbox=box,vector=vec)
        one=body([0,0,60,120],[1.,0.])
        two=body([10,0,80,110],[0.,1.])
        face=dict(bbox=[20,5,35,25],identity='Kiki',status='confirmed')
        photos=[photo('trip/front',[face]),photo('trip/back'),photo('trip/other',day='2026-07-02')]
        obs=[[one,two],[one],[one]]
        result=rank(photos,obs)
        self.assertFalse(result['candidates']['trip/back'])
        self.assertEqual(len(result['choices']['trip/front'][0]['boxes']),2)
        photos[0]['references']=[dict(name='Kiki',bbox=one['bbox'])]
        result=rank(photos,obs)
        self.assertEqual(result['candidates']['trip/back'][0]['status'],'pending')
        self.assertFalse(result['candidates']['trip/other'])
        self.assertFalse(result['candidates']['trip/front'])

    def test_nested_merged_person_box(self):
        from album.appearance import associate
        face=dict(bbox=[28,5,48,30])
        bodies=[dict(bbox=[0,0,100,200]),dict(bbox=[-5,0,260,200])]
        mapping,occupied=associate([face],bodies)
        self.assertEqual(mapping,{0:face})
        self.assertEqual(occupied,{0,1})
