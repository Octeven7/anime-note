"""Compile a separate harness with stubbed presence checks and installer processes.
The real bootstrappers are extracted and hashed but never executed.
"""

import hashlib
import re
import subprocess
from pathlib import Path

here = Path(__file__).resolve().parent
cache = here.parents[1] / ".local/pot/installer"
impl = (here / "prereqs.iss").read_text(encoding="utf-8-sig")
impl = impl[impl.index("function RunDependency") :].replace(
    "function PrepareToInstall", "function Probe"
)
impl = re.sub(
    r"Started := (?:ShellExec|Exec)\([^\n]*?\)",
    "Started := FakeInstall(IsNet, Code)",
    impl,
)
assert "Exec(" not in impl and impl.count("FakeInstall") == 2
stub = r"""[Setup]
AppName=Dependency tests
AppVersion=1
DefaultDirName={tmp}\probe
Uninstallable=no
PrivilegesRequired=lowest
CreateAppDir=no
OutputDir=.
OutputBaseFilename=Probe
[Files]
Source: "net48.exe"; Flags: dontcopy
Source: "webview2.exe"; Flags: dontcopy
[Code]
var Net, Web: Boolean;
    Mode, Calls: Integer;
function HasNet: Boolean;
begin Result := Net; end;
function HasWebView: Boolean;
begin Result := Web; end;
function FakeInstall(IsNet: Boolean; var Code: Integer): Boolean;
begin
  Calls := Calls + 1;
  Result := Mode <> 1;
  Code := 0;
  if Mode = 1 then Code := 1223
  else if Mode = 2 then Code := 3010
  else if Mode = 3 then Code := 1
  else if IsNet then Net := True else Web := True;
end;
"""
cases = """
procedure Expect(N, W: Boolean; M, Count: Integer; Expected, Reboot: Boolean);
var R: Boolean; Reason: String;
begin
  Net := N; Web := W; Mode := M; Calls := 0; R := False;
  Reason := Probe(R);
  if ((Reason = '') <> Expected) or (Calls <> Count) or (Reboot <> R) then
    RaiseException('Unexpected branch ' + IntToStr(M) + Reason);
end;
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Expect(True, True, 0, 0, True, False);
  Expect(False, True, 0, 1, True, False);
  Expect(True, False, 0, 1, True, False);
  Expect(False, False, 0, 2, True, False);
  Expect(False, False, 1, 1, False, False);
  Expect(False, False, 2, 1, False, True);
  Expect(True, False, 3, 1, False, False);
  Log('PASS seven prerequisite cases');
  Result := 'End harness without installing';
end;
"""
defs = "".join(
    "#define "
    + name
    + ' "'
    + hashlib.sha256((cache / exe).read_bytes()).hexdigest()
    + '"\n'
    for name, exe in [("NetHash", "net48.exe"), ("WebHash", "webview2.exe")]
)
(cache / "probe.iss").write_text(
    defs + stub + impl + "\n" + cases, encoding="utf-8-sig"
)
subprocess.run([cache / "inno6/ISCC.exe", "/Q", "probe.iss"], cwd=cache, check=True)
log = cache / "probe.log"
res = subprocess.run(
    [
        cache / "Probe.exe",
        "/VERYSILENT",
        "/NORESTART",
        "/SUPPRESSMSGBOXES",
        "/LOG=" + str(log),
    ],
    cwd=cache,
    timeout=60,
)
assert (
    res.returncode == 7 and b"PASS seven prerequisite cases" in log.read_bytes()
), res.returncode
print("PASS seven prerequisite cases")
