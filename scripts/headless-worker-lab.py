"""Development-only offline acceptance test for a headless AgenC job.
The default runner cannot reach an existing wallet or sign a transaction.
No untrusted marketplace requests or customer files enter this lab.
"""

import hashlib
import json
import os
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
model = here / "test-model.gguf"
engine = here / "engine.tar.gz"
system = {"PATH": "/usr/bin:/bin", "HOME": "/tmp"}


def emit(event, **items):
    print(json.dumps(dict(event=event, **items)), flush=True, file=sys.stderr)


def checksum(p, expected):
    with p.open("rb") as f:
        actual = hashlib.file_digest(f, "sha256").hexdigest()
    if actual != expected:
        raise ValueError("Asset did not match pin")


def confined(data, program, binds, seconds=55, env=()):
    base = [
        "/usr/bin/timeout",
        "-k",
        "3",
        str(seconds),
        "/usr/bin/prlimit",
        "--cpu=155",
        "--as=4294967296",
        "--fsize=8388608",
        "--nofile=128",
        "--core=0",
        "--",
        "/usr/bin/bwrap",
        "--unshare-all",
        "--unshare-user",
        "--disable-userns",
        "--die-with-parent",
        "--new-session",
        "--cap-drop",
        "ALL",
        "--ro-bind",
        "/usr/lib",
        "/usr/lib",
        "--symlink",
        "usr/lib",
        "/lib",
    ]
    if Path("/usr/lib64").is_dir():
        base += [
            "--ro-bind",
            "/usr/lib64",
            "/usr/lib64",
            "--symlink",
            "usr/lib64",
            "/lib64",
        ]
    for src, dest in binds:
        base += ["--ro-bind", str(src), dest]
    base += [
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--size",
        "67108864",
        "--tmpfs",
        "/tmp",
        "--dir",
        "/task",
        "--chdir",
        "/task",
        "--ro-bind-data",
        "0",
        "/input",
        "--clearenv",
        "--setenv",
        "HOME",
        "/tmp",
        "--setenv",
        "LANG",
        "C.UTF-8",
        *env,
        "--",
        *program,
    ]
    with tempfile.TemporaryFile() as output:
        p = subprocess.run(
            base,
            check=False,
            input=data.encode(),
            stdout=output,
            stderr=None if program[0] == "/python" and not data else subprocess.DEVNULL,
            cwd="/",
            env=system,
            timeout=seconds + 6,
            close_fds=True,
        )
        output.seek(0)
        result = output.read(65537)
        if p.returncode or len(result) > 65536:
            raise ValueError(f"Worker stopped or exceeded its limits ({p.returncode})")
        return result.decode()


def verify_python(code):
    # Only a known, pure expression subset is needed for this particular test.
    checker = """import ast,os
src=open('/input',encoding='utf-8').read()
tree=ast.parse(src)
assert len(tree.body)==1 and isinstance(tree.body[0],ast.FunctionDef)
f=tree.body[0]
assert f.name=='normalize' and len(f.args.args)==1 and not f.decorator_list and not f.args.defaults and not f.args.kw_defaults
for x in ast.walk(tree):
 assert type(x) in {ast.Module,ast.FunctionDef,ast.arguments,ast.arg,ast.Return,ast.Name,ast.Load,ast.Store,ast.Constant,ast.Attribute,ast.Call,ast.Assign,ast.Expr}
 if isinstance(x,ast.Attribute):assert x.attr in {'casefold','lower','join','split','strip'}
 if isinstance(x,ast.Call):assert isinstance(x.func,ast.Attribute)
 if isinstance(x,ast.Constant):assert isinstance(x.value,str) and len(x.value)<=140
 if isinstance(x,ast.Name):assert x.id in {'s','text','parts','words','str','normalized','result'}
scope={'__builtins__':{},'str':str}
exec(compile(tree,'fixture','exec'),scope)
for s,y in [(' A   B ','a b'),('Straße','strasse'),('   ',''),('a\\tB\\nC','a b c'),('Café','café'),(' ΑΣ ','ασ')]:
 assert scope['normalize'](s)==y
print('six-passed')
"""
    if len(code) > 1600:
        raise ValueError("Code is too long")
    if (
        confined(
            code,
            ["/python", "-I", "-S", "-B", "-c", checker],
            [(Path("/usr/bin/python3").resolve(), "/python")],
            6,
        ).strip()
        != "six-passed"
    ):
        raise ValueError("Checks failed")


def probe():
    code = """import os,json
assert os.getcwd()=='/task'
assert all(not os.path.exists(x) for x in ['/home','/workspace','/run/user','/root','/var','/sys','/etc','/engine','/model.gguf'])
assert os.environ.get('PWD','/task')=='/task' and os.environ.get('HOME')=='/tmp'
assert not set(os.environ).difference({'HOME','LANG','LC_CTYPE','PWD'})
assert not any(line.split(':')[0].strip()!='lo' for line in open('/proc/net/dev') if ':' in line)
print('probe-pass')
"""
    if (
        confined(
            "",
            ["/python", "-I", "-S", "-B", "-c", code],
            [(Path("/usr/bin/python3").resolve(), "/python")],
            6,
        ).strip()
        != "probe-pass"
    ):
        raise ValueError("No room available")
    emit(
        "isolated_probe",
        network="loopback only",
        account_folders="absent",
        wallet="absent",
    )


def final(raw):
    # Discard any scratch output. Only completed answers are eligible.
    if not raw.rstrip().endswith("[end of text]") or "<think>" in raw.rsplit("</think>", 1)[-1]:
        raise ValueError("incomplete reply")
    return raw.rsplit("</think>", 1)[-1].strip().removesuffix("[end of text]").strip()


def get_code(answer):
    code = answer.strip()
    if code.startswith("```python") and code.endswith("```"):
        code = code[9:-3].strip()
    verify_python(code)
    return code


def inference(binaries, prompt, seed):
    if seed != 10:
        prompt += (
            "\nThe prior draft failed the job checks. Recheck all requirements. "
            "Your answer must use casefold() for Unicode, not lower(). "
            "Use split() without a delimiter for arbitrary whitespace. "
            "Return a string, not a list."
        )
    data = (
        "<|im_start|>system\nRespond only with the requested Python function as plain code. Write one return statement using only Python string operations. Respect the exact signature and all tests. No explanation, examples, imports or Markdown. /no_think<|im_end|>\n<|im_start|>user\n"
        + prompt
        + "<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"
    )
    return final(
        confined(
            data,
            [
                "/engine/llama-completion",
                "--offline",
                "--no-conversation",
                "--no-display-prompt",
                "--no-warmup",
                "--no-context-shift",
                "--no-perf",
                "-m",
                "/model.gguf",
                "-t",
                "3",
                "-c",
                "2048",
                "-n",
                "320",
                "--temp",
                "0.55",
                "--top-p",
                "0.95",
                "--top-k",
                "20",
                "--seed",
                str(seed),
                "-f",
                "/input",
            ],
            [(binaries, "/engine"), (model, "/model.gguf")],
            90,
            ("--setenv", "LD_LIBRARY_PATH", "/engine", "--setenv", "PATH", "/engine"),
        )
    )


def asset_versions():
    def version(path):
        s = path.stat()
        return (s.st_dev, s.st_ino, s.st_size, s.st_ctime_ns, s.st_mtime_ns)
    return hashlib.sha256(json.dumps([version(model), version(engine)]).encode()).hexdigest()


def check_assets():
    versions = asset_versions()
    checksum(model, "9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031")
    checksum(engine, "d631ae492143ce7c059d2625c33a729a91aa22a75b2c14392dee2ccea6b79ecb")
    if versions != asset_versions():
        raise ValueError("The assets changed during verification")
    return versions


def main():
    os.umask(0o077)
    if not __debug__:
        raise RuntimeError("Requires validation enabled")
    probe()
    # A practice provider polls every three seconds. Repeated readiness
    # probes check the same files as preflight. Generation always verifies
    # both full hashes again before reading the model or running the binary.
    if len(sys.argv) == 3 and sys.argv[1] == "room-check":
        if sys.argv[2] != asset_versions():
            raise ValueError("Recheck the worker assets")
        print("ready")
        return
    data = sys.stdin.buffer.read(2001).decode("utf-8")
    if sys.argv[1:] == ["verify"]:
        verify_python(data)
        print("six-passed")
        return
    if (
        sys.argv[1:] not in (["preflight"], ["generate"])
        or data
        != "Write only one Python function def normalize(s) that returns a new string. Normalize whitespace by splitting s on arbitrary whitespace and joining words with a single ASCII space. Apply Unicode casefold(), not lower(). Examples: '   HELLO    Straße  ' becomes 'hello strasse', and whitespace alone becomes the empty string. No imports."
    ):
        raise ValueError("Unexpected test brief")
    versions = check_assets()
    if sys.argv[1:] == ["preflight"]:
        for sample in [
            "def normalize(s):\n    return s.lower().strip()",
            "def normalize(s):\n    return str.split(s, ' ').join(s).casefold()",
        ]:
            try:
                get_code(sample)
            except ValueError:
                continue
            raise ValueError("An invalid practice answer passed")
        emit("bad_code_rejected", count=2)
        print(versions)
        return
    with tempfile.TemporaryDirectory(prefix="agenc-inference-", dir=here) as tmp:
        with tarfile.open(engine, "r:gz") as a:
            a.extractall(tmp, filter="data")
        binaries = Path(tmp) / "llama-b13559"
        for attempt, seed in enumerate(range(10, 25), start=1):
            try:
                result = get_code(inference(binaries, data, seed))
            except ValueError:
                emit("draft_rejected", attempt=attempt)
                continue
            emit("draft_passed", attempt=attempt)
            print(result)
            return
        raise ValueError("No validated answer")


if __name__ == "__main__":
    try:
        main()
    except (
        ValueError,
        OSError,
        RuntimeError,
        subprocess.SubprocessError,
        tarfile.TarError,
    ) as error:
        emit("worker_stopped", error=type(error).__name__)
        sys.exit(1)
