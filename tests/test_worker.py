"""离线验证编程流程、Flash 边界和合作式锁，不连接硬件。"""
import copy
import hashlib
import importlib.util
import json
import multiprocessing
import os
import struct
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import patch

WORKER = Path(__file__).resolve().parents[1] / "runtime/worker.py"
spec = importlib.util.spec_from_file_location("x_pyocd_worker", WORKER)
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


def lock_child(identity, namespace, connection):
    try:
        with worker.probe_lock(identity, namespace):
            connection.send("acquired")
    except RuntimeError:
        connection.send("busy")
    finally:
        connection.close()


class FakeConnector:
    def __init__(self, segments, failures=()):
        self.segments = segments
        self.failures = failures
        self.events = []
        self.probe_queries = []
        self.jlink_command_rc = 0
        self.probes = [types.SimpleNamespace(unique_id="TEST-PROBE", description="offline")]

    def get_all_connected_probes(self, **kwargs):
        assert kwargs.get("blocking") is False
        assert set(kwargs) <= {"blocking", "unique_id"}
        self.probe_queries.append(kwargs)
        return self.probes

    def session_with_chosen_probe(self, **kwargs):
        frequency = kwargs["frequency"]
        self.events.append(("connect", frequency, kwargs))
        connector = self

        class Session:
            def close(self):
                connector.events.append(("close", frequency))

            def __enter__(self):
                connector.events.append(("enter", frequency))
                return self

            def __exit__(self, *exc):
                connector.events.append(("exit", frequency))

        class Target:
            def reset_and_halt(self):
                connector.events.append(("reset_and_halt", frequency))

            def halt(self):
                connector.events.append(("halt", frequency))

            def reset(self):
                connector.events.append(("reset", frequency))

            def read_memory_block8(self, address, size):
                connector.events.append(("read", frequency, address, size))
                for start, data in connector.segments:
                    if start <= address and address + size <= start + len(data):
                        output = list(data[address-start:address-start+size])
                        if frequency in connector.failures:
                            output[0] ^= 1
                        return output
                raise AssertionError("读回地址超出已下载段")

        session = Session()
        session.target = Target()
        session.frequency = frequency
        def command(text):
            connector.events.append(("pre_open", text))
            return connector.jlink_command_rc
        session.probe = types.SimpleNamespace(_link=types.SimpleNamespace(
            exec_command=command, firmware_version="fixture-firmware"))
        return session

    def programmer(self, session, **kwargs):
        assert kwargs["chip_erase"] == "sector"
        if len(kwargs) > 1:
            self.events.append(("flash_options", kwargs))
        self.events.append(("sector", session.frequency))
        connector = self

        class Programmer:
            def program(self, filename, **options):
                connector.events.append(("program", session.frequency, filename))
                if options:
                    connector.events.append(("program_options", options))

        return Programmer()


class WorkerTests(unittest.TestCase):
    def test_jlink_protection_applies_to_session_probe_before_open(self):
        self.config["debug"]["probe_type"] = "jlink"
        self.config["flash"]["frequencies"] = [100000]
        original = copy.deepcopy(self.config)
        connector = FakeConnector(self.segments)
        result = self.execute(connector)
        self.assertEqual(connector.probe_queries, [{"blocking": False, "unique_id": "jlink:"}])
        self.assertEqual(connector.events[0][2]["unique_id"], "jlink:TEST-PROBE")
        self.assertEqual(connector.events[1:4], [("pre_open", "DisableAutoUpdateFW"),
                                               ("pre_open", "SuppressInfoUpdateFW"), ("enter", 100000)])
        self.assertTrue(result["attempts"][0]["automatic_firmware_update_disabled"])
        options = json.loads(next(Path(self.config["report_dir"]).glob("*/pyocd.json")).read_text())
        self.assertIs(options["jlink.non_interactive"], False)
        self.assertIs(options["jlink.power"], False)
        self.assertEqual(self.config, original)

    def test_jlink_guard_failure_never_opens_or_programs(self):
        self.config["debug"]["probe_type"] = "jlink"
        self.config["flash"]["frequencies"] = [100000]
        connector = FakeConnector(self.segments)
        connector.jlink_command_rc = 1
        with self.assertRaisesRegex(RuntimeError, "全部配置频率执行失败"):
            self.execute(connector)
        self.assertEqual([e[0] for e in connector.events], ["connect", "pre_open", "close"])
        self.assertIn("拒绝打开", self.reports()[0]["attempts"][0]["error"])

    def test_typed_dap_preserves_flow_and_programming_options(self):
        self.config["debug"]["probe_type"] = "cmsisdap"
        self.config["flash"].update(smart_flash=False, keep_unwritten=True)
        connector = FakeConnector(self.segments)
        self.execute(connector)
        self.assertEqual(connector.probe_queries[0]["unique_id"], "cmsisdap:")
        self.assertEqual(connector.events[0][2]["unique_id"], "cmsisdap:TEST-PROBE")
        self.assertNotIn("pre_open", [e[0] for e in connector.events])
        self.assertIn(("flash_options", {"chip_erase": "sector", "smart_flash": False,
                                         "keep_unwritten": True}), connector.events)

    def test_invalid_programming_flags_rejected_before_connect(self):
        for name in ("smart_flash", "keep_unwritten"):
            self.config["flash"][name] = "false"
            connector = FakeConnector(self.segments)
            with self.assertRaisesRegex(ValueError, "必须为布尔值"):
                self.execute(connector)
            self.assertEqual(connector.events, [])
            del self.config["flash"][name]

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="x-pyocd-test-")
        self.addCleanup(self.temp.cleanup)
        self.config = {
            "host": "linux", "project_root": self.temp.name,
            "report_dir": str(Path(self.temp.name) / "reports"),
            "chip": "test-chip", "lock_namespace": "x-pyocd-tests",
            "debug": {"probe": "test-probe", "frequency": 100000, "connect": "halt", "protocol": "swd"},
            "pyocd": {"target_override": "test", "cache.enable_memory": False,
                      "cache.read_code_from_elf": False},
            "artifacts": {"elf": "test.elf"},
            "memory": {"flash": {"start": 0x08000000, "size": 0x10000}},
            "flash": {"verify": True, "frequencies": [4000000, 100000]},
        }
        self.segments = [(0x08000000, bytes(range(256)) * 9), (0x08003000, b"second segment")]

    def execute(self, connector, operation="flash"):
        return worker.execute(self.config, operation, connector=connector,
                              programmer=connector.programmer,
                              segments_reader=lambda *_: self.segments)

    def reports(self):
        return [json.loads(file.read_text()) for file in Path(self.config["report_dir"]).glob("*/result.json")]

    def test_flash_order_chunks_readback_and_config_isolation(self):
        before = copy.deepcopy(self.config)
        connector = FakeConnector(self.segments)
        result = self.execute(connector)
        names = [event[0] for event in connector.events]
        self.assertEqual(names, ["connect", "enter", "reset_and_halt", "sector", "program", "halt",
                                 "read", "read", "read", "read", "reset", "exit"])
        reads = [event[2:] for event in connector.events if event[0] == "read"]
        self.assertEqual(reads, [(0x08000000, 1024), (0x08000400, 1024), (0x08000800, 256),
                                (0x08003000, 14)])
        self.assertEqual(result["status"], "PASS")
        self.assertEqual(result["attempts"][0]["bytes"], 2318)
        self.assertEqual(self.config, before)
        self.assertEqual(self.reports(), [result])
        directory = next(Path(self.config["report_dir"]).iterdir())
        for address, data in self.segments:
            self.assertEqual((directory / f"readback-4000000-{address:08x}.bin").read_bytes(), data)

    def test_failed_readback_retries_frequency_and_resets_only_success(self):
        connector = FakeConnector(self.segments, failures=[4000000])
        result = self.execute(connector)
        self.assertEqual([item["status"] for item in result["attempts"]], ["FAIL", "PASS"])
        self.assertIn("实读不一致", result["attempts"][0]["error"])
        self.assertEqual([event[1] for event in connector.events if event[0] == "reset"], [100000])
        self.assertEqual([event[1] for event in connector.events if event[0] == "exit"], [4000000, 100000])

    def test_all_readback_failures_save_report_and_release_lock(self):
        connector = FakeConnector(self.segments, failures=[4000000, 100000])
        with self.assertRaisesRegex(RuntimeError, "全部配置频率执行失败"):
            self.execute(connector)
        report = self.reports()[0]
        self.assertEqual(report["status"], "FAIL")
        self.assertEqual(len(report["attempts"]), 2)
        self.assertNotIn("reset", [event[0] for event in connector.events])
        with worker.probe_lock("TEST-PROBE", self.config["lock_namespace"]):
            pass

    def test_verify_false_programs_without_readback(self):
        self.config["flash"]["verify"] = False
        connector = FakeConnector(self.segments)
        result = self.execute(connector)
        self.assertNotIn("read", [event[0] for event in connector.events])
        self.assertFalse(result["attempts"][0]["verified"])

    def test_bin_download_and_readback_use_explicit_file_and_address(self):
        filename = Path(self.temp.name) / "app_burn.bin"
        data = bytes(range(256)) * 5
        filename.write_bytes(data)
        self.config["artifacts"]["burn"] = str(filename)
        self.config["download"] = {"format": "bin", "artifact": "burn", "address": 0x08001000}
        connector = FakeConnector([(0x08001000, data)])
        result = self.execute(connector)
        self.assertEqual(result["image"]["size"], len(data))
        self.assertIn(("program", 4000000, str(filename)), connector.events)
        self.assertIn(("program_options", {"file_format": "bin", "base_address": 0x08001000}), connector.events)
        self.config["debug"]["connect"] = "attach"
        connector = FakeConnector([(0x08001000, data)])
        self.execute(connector, "readback")
        self.assertFalse(any(e[0] in ("program", "reset", "reset_and_halt") for e in connector.events))

    def test_bin_invalid_range_or_format_rejected_before_device_access(self):
        filename = Path(self.temp.name) / "bad.bin"
        self.config["artifacts"]["burn"] = str(filename)
        connector = FakeConnector([])
        for address, data in [(0x07ffffff, b"x"), (0x0800ffff, b"xx"),
                              (0x08000000, b""), (float(0x08000000), b"x")]:
            filename.write_bytes(data)
            self.config["download"] = {"format": "bin", "artifact": "burn", "address": address}
            with self.assertRaises(ValueError):
                self.execute(connector)
        self.config["download"]["format"] = "hex"
        with self.assertRaises(ValueError):
            self.execute(connector)
        self.assertEqual(connector.events, [])

    def test_reset_does_not_read_or_program_elf(self):
        self.config.pop("artifacts")
        self.config.pop("flash")
        connector = FakeConnector([])
        self.assertEqual(self.execute(connector, "reset")["status"], "PASS")
        self.assertEqual([event[0] for event in connector.events], ["connect", "enter", "reset", "exit"])

    def test_readback_checks_segments_without_changing_target_state(self):
        self.config["debug"]["connect"] = "attach"
        self.config.pop("flash")
        connector = FakeConnector(self.segments)
        result = self.execute(connector, "readback")
        names = [event[0] for event in connector.events]
        self.assertEqual(names, ["connect", "enter", "read", "read", "read", "read", "exit"])
        self.assertFalse(connector.events[0][2]["resume_on_disconnect"])
        self.assertEqual(result["attempts"][0]["bytes"], 2318)
        self.assertTrue(result["attempts"][0]["verified"])
        self.assertEqual(self.reports(), [result])

    def test_readback_failure_never_programs_or_resets(self):
        self.config["debug"]["connect"] = "attach"
        connector = FakeConnector(self.segments, failures=[100000])
        with self.assertRaisesRegex(RuntimeError, "全部配置频率执行失败"):
            self.execute(connector, "readback")
        self.assertEqual(self.reports()[0]["status"], "FAIL")
        self.assertEqual([event[0] for event in connector.events],
                         ["connect", "enter", "read", "read", "read", "exit"])

    def test_readback_rejects_reset_connect_mode_and_caches_before_connect(self):
        connector = FakeConnector(self.segments)
        with self.assertRaisesRegex(ValueError, "attach"):
            self.execute(connector, "readback")
        self.config["debug"]["connect"] = "attach"
        for field in ("cache.enable_memory", "cache.read_code_from_elf"):
            with self.subTest(field=field):
                self.config["pyocd"][field] = True
                with self.assertRaisesRegex(ValueError, "缓存"):
                    self.execute(connector, "readback")
                self.config["pyocd"][field] = False
        self.assertEqual(connector.events, [])

    def test_probe_list_does_not_create_report(self):
        result = worker.execute({}, "probes", connector=FakeConnector([]))
        self.assertEqual(result["probes"][0]["id"], "TEST-PROBE")
        self.assertFalse(Path(self.config["report_dir"]).exists())

    def test_probe_selection_rejects_zero_and_multiple_matches(self):
        probes = [types.SimpleNamespace(unique_id="ABC1"), types.SimpleNamespace(unique_id="ABC2")]
        self.assertEqual(worker.select_probe(probes, "bc1").unique_id, "ABC1")
        for requested in ("absent", "abc", None):
            with self.assertRaises(RuntimeError):
                worker.select_probe(probes, requested)

    def test_connection_failure_report_and_fallback(self):
        connector = FakeConnector(self.segments)
        original = connector.session_with_chosen_probe
        connector.session_with_chosen_probe = lambda **kw: None if kw["frequency"] == 4000000 else original(**kw)
        result = self.execute(connector)
        self.assertEqual(result["attempts"][0]["error"], "探针不可用")
        self.assertEqual(result["status"], "PASS")

    def test_programming_failure_skips_readback_and_retries(self):
        connector = FakeConnector(self.segments)
        original = connector.programmer
        def programmer(session, **kwargs):
            if session.frequency == 4000000:
                class FailingProgrammer:
                    def program(self, _):
                        raise RuntimeError("测试扇区编程失败")
                return FailingProgrammer()
            return original(session, **kwargs)
        connector.programmer = programmer
        result = self.execute(connector)
        self.assertEqual(result["attempts"][0]["error"], "测试扇区编程失败")
        self.assertEqual(result["status"], "PASS")
        self.assertNotIn(4000000, [event[1] for event in connector.events if event[0] in ("read", "reset")])

    def test_elf_segments_sort_filter_and_boundaries(self):
        # 新后端以真实 ELF 字节验证两种word size/byte order，不再依赖elftools替身。
        filename = Path(self.temp.name) / "sample.elf"
        def write(segments, bits=32, endian="<"):
            header_size, entry_size = (52, 32) if bits == 32 else (64, 56)
            image = bytearray(header_size)
            image[:16] = b"\x7fELF" + bytes([1 if bits == 32 else 2, 1 if endian == "<" else 2, 1]) + bytes(9)
            if bits == 32:
                struct.pack_into(endian + "HHIIIIIHHHHHH", image, 16, 2, 40, 1, 0x08000000, header_size, 0, 0, header_size, entry_size, len(segments), 40, 0, 0)
            else:
                struct.pack_into(endian + "HHIQQQIHHHHHH", image, 16, 2, 62, 1, 0x08000000, header_size, 0, 0, header_size, entry_size, len(segments), 64, 0, 0)
            payload = bytearray()
            for address, data, kind in segments:
                offset = header_size + entry_size * len(segments) + len(payload)
                values = (kind, offset, 0xdead0000, address, len(data), len(data), 5, 1) if bits == 32 else (kind, 5, offset, 0xdead0000, address, len(data), len(data), 1)
                image.extend(struct.pack(endian + ("IIIIIIII" if bits == 32 else "IIQQQQQQ"), *values)); payload.extend(data)
            filename.write_bytes(image + payload)
        memory = self.config["memory"]["flash"]
        for bits in (32, 64):
            for endian in ("<", ">"):
                write([(0x08003000, b"b", 1), (0x08000000, b"a", 1), (0, b"metadata", 4), (0, b"", 1)], bits, endian)
                self.assertEqual(worker.flash_segments(filename, memory), [(0x08000000, b"a"), (0x08003000, b"b")])
                # PN_XNUM 从 section[0].sh_info 读取真实 program-header 数量。
                raw = bytearray(filename.read_bytes()); section_at = len(raw)
                raw.extend(bytes(40 if bits == 32 else 64))
                struct.pack_into(endian + ("I" if bits == 32 else "Q"), raw, 32 if bits == 32 else 40, section_at)
                struct.pack_into(endian + "H", raw, 44 if bits == 32 else 56, 0xffff)
                struct.pack_into(endian + "H", raw, 46 if bits == 32 else 58, 40 if bits == 32 else 64)
                struct.pack_into(endian + "H", raw, 48 if bits == 32 else 60, 1)
                struct.pack_into(endian + "I", raw, section_at + (28 if bits == 32 else 44), len([(0, 0)] * 4))
                filename.write_bytes(raw)
                self.assertEqual(worker.flash_segments(filename, memory), [(0x08000000, b"a"), (0x08003000, b"b")])
        for address, data in ((0x07ffffff, b"a"), (0x0800ffff, b"ab"), (0x08010000, b"a")):
            write([(address, data, 1)])
            with self.assertRaisesRegex(ValueError, "超出配置的 Flash"):
                worker.flash_segments(filename, memory)
        write([(0x0800ffff, b"a", 1)])
        self.assertEqual(worker.flash_segments(filename, memory), [(0x0800ffff, b"a")])
        write([(0, b"", 1)])
        with self.assertRaisesRegex(ValueError, "没有可下载"):
            worker.flash_segments(filename, memory)

    def test_independent_verify_is_real_read_only_and_reports_first_mismatch(self):
        self.config["debug"]["connect"] = "attach"
        connector = FakeConnector(self.segments)
        result = self.execute(connector, "verify")
        self.assertEqual(result["status"], "PASS")
        self.assertNotIn("program", [e[0] for e in connector.events])
        self.assertFalse(any(e[0] in ("reset", "halt", "reset_and_halt") for e in connector.events))
        target = types.SimpleNamespace(read_memory_block8=lambda address, count: [1, 2, 9, 4][:count])
        with self.assertRaises(worker.VerificationError) as error:
            worker.verify_segments(target, [(0x08000000, bytes([1, 2, 3, 4]))], Path(self.temp.name), 100000)
        self.assertEqual(error.exception.address, 0x08000002)

    def test_verify_cache_rejected_before_backend_access(self):
        connector = FakeConnector(self.segments)
        self.config["pyocd"]["cache.enable_memory"] = True
        with self.assertRaisesRegex(ValueError, "缓存"):
            self.execute(connector)
        self.assertEqual(connector.events, [])

    def test_cancel_inside_verify_closes_session_and_preserves_current_report(self):
        self.config["debug"]["connect"] = "attach"
        connector = FakeConnector(self.segments)
        original = connector.session_with_chosen_probe
        def session(**kwargs):
            value = original(**kwargs)
            def interrupted(*args):
                raise KeyboardInterrupt("fixture cancelled")
            value.target.read_memory_block8 = interrupted
            return value
        connector.session_with_chosen_probe = session
        with self.assertRaises(worker.OperationError) as failure:
            self.execute(connector, "verify")
        self.assertEqual(failure.exception.code, 130)
        self.assertEqual(failure.exception.result["status"], "CANCELLED")
        self.assertIn("exit", [e[0] for e in connector.events])
        self.assertEqual(self.reports()[0]["status"], "CANCELLED")
        with worker.probe_lock("TEST-PROBE", self.config["lock_namespace"]):
            pass

    @unittest.skipUnless(os.name == "posix", "此用例验证 Linux flock；Windows 锁需 Windows 环境")
    def test_legacy_lock_compatible_cross_process_and_exception_release(self):
        # 文件名编码与 MSP 一致；namespace=gd32 可与旧工具共享同一锁。
        import fcntl
        identity = "TEST-LOCK-COMPATIBILITY"
        key = hashlib.sha256(identity.encode()).hexdigest()[:24]
        filename = Path(tempfile.gettempdir()) / f"gd32-{os.getuid()}-{key}.lock"
        with filename.open("a+b") as legacy:
            fcntl.flock(legacy, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaisesRegex(RuntimeError, "其他工具"):
                with worker.probe_lock(identity, "gd32"):
                    self.fail("旧锁持有期间不应取得锁")
        ctx = multiprocessing.get_context("spawn")
        def child_result():
            parent, child = ctx.Pipe(duplex=False)
            process = ctx.Process(target=lock_child, args=(identity, "gd32", child))
            process.start()
            child.close()
            try:
                self.assertTrue(parent.poll(10), "锁测试子进程超时")
                result = parent.recv()
                process.join(10)
                self.assertEqual(process.exitcode, 0)
                return result
            finally:
                if process.is_alive():
                    process.terminate()
                    process.join()
                parent.close()
        with self.assertRaisesRegex(ValueError, "测试异常"):
            with worker.probe_lock(identity, "gd32"):
                self.assertEqual(child_result(), "busy")
                raise ValueError("测试异常")
        self.assertEqual(child_result(), "acquired")


if __name__ == "__main__":
    unittest.main(verbosity=2)
