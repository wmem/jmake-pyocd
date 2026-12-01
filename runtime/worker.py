# Derived from x-pyocd commit 4ce9fc1, Copyright 2026 MeM, MIT; see LICENSE.
"""执行传入的 pyOCD 配置；不解释板描述，不安装依赖。"""
import argparse
import contextlib
import hashlib
import json
import logging
import os
import signal
import struct
import sys
from pathlib import Path
import tempfile
import time


def select_probe(probes, requested=None):
    if requested:
        probes = [p for p in probes if requested.lower() in p.unique_id.lower()]
    if len(probes) != 1:
        raise RuntimeError(f"探针匹配数量为 {len(probes)}，请核对 debug.probe")
    return probes[0]


def connected_probes(connector, debug):
    options = {"blocking": False}
    if debug.get("probe_type"):
        options["unique_id"] = debug["probe_type"] + ":"
    return connector.get_all_connected_probes(**options)


def prepare_jlink(session, attempt):
    """对本次 Session 真正使用的探针设置保护，必须先于 open。"""
    attempt["pre_open_commands"] = []
    for command in ("DisableAutoUpdateFW", "SuppressInfoUpdateFW"):
        rc = session.probe._link.exec_command(command)
        attempt["pre_open_commands"].append({"command": command, "return_code": rc})
        if rc != 0:
            raise RuntimeError(f"{command} 返回 {rc}，拒绝打开 J-Link")
    attempt["automatic_firmware_update_disabled"] = True


@contextlib.contextmanager
def probe_lock(identity, namespace, *, held=False):
    # 测试桥接可在整个生命周期持锁，内部操作显式复用同一把锁。
    if held:
        yield
        return
    # 沿用 MSP 的探针标识编码，namespace由config提供，可与旧工具共享锁。
    key = hashlib.sha256(identity.encode()).hexdigest()[:24]
    owner = "windows" if os.name == "nt" else str(os.getuid())
    file = Path(tempfile.gettempdir()) / f"{namespace}-{owner}-{key}.lock"
    with file.open("a+b") as handle:
        try:
            if os.name == "nt":
                import msvcrt
                if handle.seek(0, os.SEEK_END) == 0:
                    handle.write(b"\0")
                    handle.flush()
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise RuntimeError(f"探针正在被其他工具使用：{identity}") from exc
        try:
            yield
        finally:
            if os.name == "nt":
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)


def flash_segments(filename, memory):
    """无需连接或第三方模块的 ELF32/64 PT_LOAD 物理地址校验。"""
    data = Path(filename).read_bytes()
    if len(data) < 16 or data[:4] != b"\x7fELF" or data[4] not in (1, 2) or data[5] not in (1, 2):
        raise ValueError("无效 ELF 标识或不支持的 ELF class/byte order")
    order = "<" if data[5] == 1 else ">"
    size = 52 if data[4] == 1 else 64
    if len(data) < size:
        raise ValueError("ELF header 截断")
    if data[4] == 1:
        phoff = struct.unpack_from(order + "I", data, 28)[0]
        shoff = struct.unpack_from(order + "I", data, 32)[0]
        entsize, count = struct.unpack_from(order + "HH", data, 42)
        expected, info_offset, section_size = 32, 28, 40
    else:
        phoff = struct.unpack_from(order + "Q", data, 32)[0]
        shoff = struct.unpack_from(order + "Q", data, 40)[0]
        entsize, count = struct.unpack_from(order + "HH", data, 54)
        expected, info_offset, section_size = 56, 44, 64
    if count == 0xffff:
        if shoff == 0 or shoff + section_size > len(data):
            raise ValueError("ELF extended program header count 截断")
        count = struct.unpack_from(order + "I", data, shoff + info_offset)[0]
    if count and (entsize < expected or phoff + count * entsize > len(data)):
        raise ValueError("ELF program header table 截断")
    segments = []
    start, end = memory["start"], memory["start"] + memory["size"]
    for index in range(count):
        at = phoff + index * entsize
        if data[4] == 1:
            kind, offset, _, address, length, memsize, _, _ = struct.unpack_from(order + "IIIIIIII", data, at)
        else:
            kind, _, offset, _, address, length, memsize, _ = struct.unpack_from(order + "IIQQQQQQ", data, at)
        if kind != 1 or length == 0:
            continue
        if length > memsize or offset + length > len(data):
            raise ValueError("ELF PT_LOAD 数据截断或 filesz 大于 memsz")
        if not start <= address < address + length <= end:
            raise ValueError(f"ELF 加载段超出配置的 Flash：0x{address:x}+0x{length:x}")
        segments.append((address, data[offset:offset + length]))
    if not segments:
        raise ValueError("ELF 没有可下载的 Flash 加载段")
    return sorted(segments)


def load_image(config, segments_reader=None):
    """只读取文件和配置；在建立任何设备连接前完成边界校验。"""
    download = config.get("download")
    if download is None:
        filename = config["artifacts"]["elf"]
        segments = (segments_reader or flash_segments)(filename, config["memory"]["flash"])
        return filename, {}, segments, {"format": "elf", "file": filename}
    if not isinstance(download, dict) or download.get("format") != "bin":
        raise ValueError("download.format 只支持 bin")
    filename = config["artifacts"][download["artifact"]]
    data = Path(filename).read_bytes()
    memory = config["memory"]["flash"]
    address = download.get("address")
    if (type(address) is not int or not data or address < memory["start"]
            or address - memory["start"] > memory["size"]
            or len(data) > memory["size"] - (address - memory["start"])):
        raise ValueError("BIN 地址或长度超出配置的 Flash，或镜像为空")
    return (filename, {"file_format": "bin", "base_address": address}, [(address, data)],
            {"format": "bin", "artifact": download["artifact"], "file": filename,
             "address": address, "size": len(data)})


class VerificationError(RuntimeError):
    def __init__(self, address):
        self.address = address
        super().__init__(f"Flash 实读不一致：0x{address:08x}")

def verify_segments(target, segments, report, frequency):
    """读回真实加载段并保存证据，不改变目标运行状态。"""
    result = {"bytes": 0, "segments": []}
    for address, expected in segments:
        actual = bytearray()
        for offset in range(0, len(expected), 1024):
            actual.extend(target.read_memory_block8(
                address + offset, min(1024, len(expected) - offset)))
        (report / f"readback-{frequency}-{address:08x}.bin").write_bytes(actual)
        if actual != expected:
            mismatch = next((i for i, (a, b) in enumerate(zip(actual, expected)) if a != b), min(len(actual), len(expected)))
            raise VerificationError(address + mismatch)
        result["segments"].append({"address": address, "size": len(expected)})
        result["bytes"] += len(expected)
    return result


class OperationError(RuntimeError):
    def __init__(self, message, result, code=1):
        super().__init__(message)
        self.result, self.code = result, code


def execute(config, operation, *, connector=None, programmer=None, segments_reader=None, lock_held=False):
    if sys.platform != "linux":
        raise RuntimeError("jmake-pyocd 首版仅支持 Linux")
    if operation not in ("flash", "reset", "probes", "readback", "verify", "check"):
        raise ValueError(f"未知操作：{operation}")
    if operation != "probes":
        if not isinstance(config.get("chip"), str) or not config["chip"]:
            raise ValueError("chip 必须是非空目标名称")
    if operation in ("flash", "readback", "verify", "check"):
        memory = config["memory"]["flash"]
        if any(type(memory.get(k)) is not int for k in ("start", "size")) or memory["start"] < 0 or memory["size"] <= 0 or memory["start"] + memory["size"] > 2**64:
            raise ValueError("memory.flash 需要合法正长度地址范围")
    if operation in ("verify", "readback") or operation == "flash" and config["flash"]["verify"]:
        if config["pyocd"].get("cache.enable_memory") is not False or config["pyocd"].get("cache.read_code_from_elf") is not False:
            raise ValueError("实际验证必须关闭内存与 ELF 读取缓存")
    flash_options = {"chip_erase": "sector"}
    if operation == "flash":
        for name in ("smart_flash", "keep_unwritten"):
            if name in config["flash"]:
                if type(config["flash"][name]) is not bool:
                    raise ValueError("flash." + name + " 必须为布尔值")
                flash_options[name] = config["flash"][name]
    if operation in ("readback", "verify"):
        if config["debug"]["connect"] != "attach":
            raise ValueError("readback 必须使用 attach，不改变目标运行状态")
        if (config["pyocd"].get("cache.enable_memory") is not False
                or config["pyocd"].get("cache.read_code_from_elf") is not False):
            raise ValueError("readback 必须关闭内存与 ELF 读取缓存")
    if operation in ("flash", "readback", "verify", "check"):
        filename, program_options, segments, image = load_image(config, segments_reader)
    if operation == "check":
        return {"status": "PASS", "image": image, "segments": [{"address": a, "size": len(b)} for a, b in segments]}
    # 支持注入后端以验证真实流程；只有实际执行才导入 pyOCD。
    if connector is None:
        from pyocd.core.helpers import ConnectHelper
        connector = ConnectHelper
    if operation == "probes":
        probes = connector.get_all_connected_probes(blocking=False)
        data = {"status": "PASS", "probes": [{"id": p.unique_id, "description": p.description} for p in probes]}
        print(json.dumps(data, ensure_ascii=False))
        return data
    if operation in ("flash", "readback", "verify", "check"):
        if operation == "flash" and programmer is None:
            from pyocd.flash.file_programmer import FileProgrammer
            programmer = FileProgrammer
    debug = config["debug"]
    probe_type = debug.get("probe_type")
    if probe_type not in (None, "jlink", "cmsisdap"):
        raise ValueError("debug.probe_type 只支持 jlink/cmsisdap")
    probe = select_probe(connected_probes(connector, debug), debug["probe"])
    report = Path(config["report_dir"]) / (
        operation + "-" + (config.get("request_id") or (time.strftime("%Y%m%d-%H%M%S") + f"-{time.time_ns() % 1000000000:09d}")))
    report.mkdir(parents=True)
    result = {"status": "FAIL", "chip": config["chip"], "probe": probe.unique_id, "attempts": [], "operation": operation, "request_id": config.get("request_id"), "report_dir": str(report)}
    if probe_type:
        result["probe_type"] = probe_type
    if operation in ("flash", "readback", "verify", "check"):
        result["image"] = image
        result["segments"] = [{"address": a, "size": len(b)} for a, b in segments]
    if operation == "flash":
        result["programming_options"] = flash_options
    pyocd_file = report / "pyocd.json"
    options = dict(config["pyocd"])
    if probe_type == "jlink":
        # 避免 pyOCD 的默认静默更新设置覆盖连接前的升级保护；不由探针供电。
        options.update({"jlink.non_interactive": False, "jlink.power": False})
    pyocd_file.write_text(json.dumps(options, ensure_ascii=False, indent=2) + "\n")
    frequencies = config["flash"]["frequencies"] if operation == "flash" else [config["debug"]["frequency"]]
    try:
        with probe_lock(probe.unique_id, config["lock_namespace"], held=lock_held):
            for frequency in frequencies:
                attempt = {"frequency": frequency, "status": "FAIL", "stage": "connect"}
                result["attempts"].append(attempt)
                try:
                    session = connector.session_with_chosen_probe(
                        unique_id=(probe_type + ":" if probe_type else "") + probe.unique_id, blocking=False,
                        connect_mode=config["debug"]["connect"], frequency=frequency,
                        resume_on_disconnect=operation not in ("readback", "verify"),
                        config_file=str(pyocd_file), project_dir=config["project_root"])
                    if session is None:
                        raise RuntimeError("探针不可用")
                    if probe_type == "jlink":
                        try:
                            attempt["stage"] = "probe-protection"
                            prepare_jlink(session, attempt)
                        except BaseException:
                            session.close()
                            raise
                    attempt["stage"] = "open"
                    with session:
                        if probe_type == "jlink":
                            attempt["probe_firmware_before"] = session.probe._link.firmware_version
                        if operation == "reset":
                            attempt["stage"] = "reset"
                            session.target.reset()
                        elif operation in ("readback", "verify"):
                            attempt["stage"] = "verify"
                            attempt.update(verify_segments(session.target, segments, report, frequency))
                            attempt["verified"] = True
                        else:
                            attempt["stage"] = "prepare-target"
                            session.target.reset_and_halt()
                            attempt["stage"] = "program"
                            programmer(session, **flash_options).program(filename, **program_options)
                            if config["flash"]["verify"]:
                                attempt["stage"] = "verify"
                                session.target.halt()
                                attempt.update(verify_segments(session.target, segments, report, frequency))
                            attempt["stage"] = "reset"
                            session.target.reset()
                            attempt.update(verified=config["flash"]["verify"], bytes=sum(len(data) for _, data in segments))
                        if probe_type == "jlink":
                            attempt["probe_firmware_after"] = session.probe._link.firmware_version
                            if attempt["probe_firmware_before"] != attempt["probe_firmware_after"]:
                                raise RuntimeError("J-Link 固件标识前后不一致")
                    attempt["status"] = result["status"] = "PASS"
                    attempt["stage"] = "complete"
                    print(f"PASS: {operation}；{frequency} Hz；{report}", flush=True)
                    return result
                except Exception as exc:
                    attempt["error"] = str(exc)
                    if isinstance(exc, VerificationError):
                        attempt["first_mismatch_address"] = exc.address
                    print(f"{frequency} Hz 失败：{exc}", flush=True)
                finally:
                    (report / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
        raise RuntimeError(f"全部配置频率执行失败，见 {report}")
    except KeyboardInterrupt as exc:
        result["status"], result["error"] = "CANCELLED", str(exc)
        if result["attempts"]:
            result["attempts"][-1]["status"] = "CANCELLED"
        raise OperationError(str(exc), result, 130) from exc
    except Exception as exc:
        result["error"] = str(exc)
        raise OperationError(str(exc), result) from exc
    finally:
        (report / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")


def main():
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True)
    parser.add_argument("--lock-held", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("operation", choices=("flash", "reset", "probes", "readback", "verify", "check"))
    args = parser.parse_args()
    def cancel(signum, frame):
        raise KeyboardInterrupt("cancelled")
    signal.signal(signal.SIGTERM, cancel)
    config = {}
    try:
        config = json.loads(Path(args.config).read_text(encoding="utf-8-sig"))
        result = execute(config, args.operation, lock_held=args.lock_held)
        code = 0
    except BaseException as exc:
        result = getattr(exc, "result", {"status": "CANCELLED" if isinstance(exc, KeyboardInterrupt) else "FAIL", "operation": args.operation, "stage": "validation-or-backend", "error": str(exc)})
        code = getattr(exc, "code", 130 if isinstance(exc, KeyboardInterrupt) else 1)
        print(str(exc), file=sys.stderr, flush=True)
    result["request_id"] = config.get("request_id")
    result.setdefault("operation", args.operation)
    print("JMAKE_RESULT " + json.dumps(result, ensure_ascii=False), flush=True)
    if code:
        raise SystemExit(code)


if __name__ == "__main__":
    main()
