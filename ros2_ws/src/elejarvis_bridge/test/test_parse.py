import os
import sys
import types

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))
sys.modules.setdefault('websocket', types.ModuleType('websocket'))  # 테스트에서는 연결 안 함

from elejarvis_bridge.ws_link import parse_finish  # noqa: E402


def test_parse_finish():
    assert parse_finish('PICKUP') == ('PICKUP', True)
    assert parse_finish('pickup,FAIL') == ('pickup', False)
    assert parse_finish(' 405 ') == ('405', True)
    assert parse_finish('HOME,fail') == ('HOME', False)


def test_pending_command():
    from elejarvis_bridge.ws_link import PendingCommand
    p = PendingCommand()
    assert p.begin({'waypoint': 'PICKUP', 'commandId': 'c1', 'deliveryId': 'd1'}, 'waypoint')
    assert not p.begin({'waypoint': 'HOME', 'commandId': 'c2', 'deliveryId': 'd1'}, 'waypoint')
    assert p.finish('HOME') is None
    assert p.finish('PICKUP,BAD') is None
    assert p.finish('PICKUP') == {'waypoint': 'PICKUP', 'ok': True, 'commandId': 'c1', 'deliveryId': 'd1'}
    assert p.finish('PICKUP') is None
    assert p.begin({'task':'pickup', 'commandId':'c3', 'deliveryId':'d2'}, 'task')
    p.clear()
    assert p.finish('pickup') is None


if __name__ == "__main__":
    test_parse_finish()
    test_pending_command()
    print("2 bridge tests passed")
