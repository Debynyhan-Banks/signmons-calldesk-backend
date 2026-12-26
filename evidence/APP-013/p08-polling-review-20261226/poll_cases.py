"""Only loaded by the isolated mirror test. Use fixture ports and virtual time."""
import test_release as r


class Cases(r.BuildTests):
    @classmethod
    def setUpClass(cls):
        cls.archive = r.BuildTests.archive

    def observe(self, costs, terminal=1336):
        starts = []
        def poll():
            if self.ports.calls[-1][1]:
                return self.ports.build('SUCCESS' if terminal is not None else 'WORKING')
            starts.append(self.elapsed-420)
            self.pause(costs[(len(starts)-1)%len(costs)])
            return self.ports.build('SUCCESS' if terminal is not None and starts[-1]>=terminal else 'WORKING')
        self.ports.overrides['poll'] = poll
        result = self.driver().run()
        self.assertEqual(starts[0],0)
        self.assertLessEqual(len(starts),164)
        self.assertEqual(self.ports.calls.count(('submit',False)),1)
        if terminal is None:
            self.assertEqual(result['status'],'BUILD_UNCONFIRMED')
            self.assertEqual(self.ports.calls.count(('cancel',True)),1)
            self.assertFalse(result['registryDigestVerified'])
            self.assertNotEqual(self.driver().closeout()['status'],'BUILT')
        else:
            self.assertEqual(result['status'],'BUILD_AWAITING_INDEPENDENT')
            self.assertNotIn(('cancel',True),self.ports.calls)
            closed = self.driver().closeout()
            self.assertEqual(closed['status'],'BUILT')
            self.assertTrue(closed['grantsAbsent'] and closed['registryDigestVerified'])
        return starts

    def test_grid(self):
        starts = self.observe([0])
        self.assertEqual(len(starts),164)
        for i,stamp in enumerate(starts):
            self.assertAlmostEqual(stamp,1336*i/163)

    def test_caps(self):
        self.assertEqual(self.observe([10]),list(range(0,1341,10)))

    def test_mixed(self):
        starts = self.observe([1,3,10,10,10,10,10,10])
        self.assertLess(len(starts),164)
        self.assertLess(starts[-2],1336)
        self.assertLess(starts[-1],1346)
        slots = [min(163,int((s+1e-8)*163/1336)) for s in starts]
        self.assertEqual(slots,sorted(set(slots)))

    def test_scheduler_delay(self):
        def pause(seconds):
            super(Cases,self).pause(seconds + (1340 if self.elapsed==420 and seconds>0 else 0))
        self.pause = pause
        starts = self.observe([0])
        self.assertEqual(len(starts),2)
        self.assertGreater(starts[-1],1336)

    def test_never_terminal(self):
        self.assertEqual(self.observe([10],None),list(range(0,1341,10)))
