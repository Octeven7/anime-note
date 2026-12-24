"""Optional read-only Windows drill. Decrypt in memory, never print user data or write the DB."""
import base64
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import sys

import win32crypt
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes


def check(condition, stage):
    if not condition:
        raise ValueError(stage)


def drill(root):
    vault = root / "vault"
    archives = sorted(p for p in vault.iterdir() if re.fullmatch(
        r"daily-\d{8}-\d{6}\.sqlite\.[a-f0-9]{64}\.dnb", p.name))
    check(archives, "archive")
    path = archives[-1]
    size = path.stat().st_size - 28
    check(0 < size < 2**31 and not path.is_symlink(), "drill size or path")
    key = win32crypt.CryptUnprotectData((root / "key.dpapi").read_bytes(), None, None, None, 1)[1]
    with path.open("rb") as source:
        nonce = source.read(12)
        source.seek(size + 12)
        tag = source.read(16)
        source.seek(12)
        decode = Cipher(algorithms.AES(key), modes.GCM(nonce, tag)).decryptor()
        decode.authenticate_additional_data(("DangoNote-offsite-v1/" + path.name).encode())
        data = bytearray()
        while len(data) < size:
            block = source.read(min(2**20, size - len(data)))
            check(block, "short read")
            data.extend(decode.update(block))
        data.extend(decode.finalize())
    check(hashlib.sha256(data).hexdigest() == path.name.split(".")[-2], "checksum")
    check(data[:16] == b"SQLite format 3\0", "database header")
    # A deserialized SQLite connection cannot open an external WAL. The verified
    # snapshot is standalone. Only the throwaway memory copy uses rollback mode.
    if data[18:20] == b"\x02\x02":
        data[18:20] = b"\x01\x01"
    with sqlite3.connect(":memory:") as db:
        db.deserialize(data)
        del data
        db.execute("PRAGMA temp_store=MEMORY")
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        check(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "integrity")
        check(db.execute("PRAGMA foreign_key_check").fetchone() is None, "foreign keys")
        check(db.execute("SELECT COUNT(*) FROM account_credentials").fetchone()[0] > 0, "accounts")
        check(db.execute("""SELECT 1 FROM account_credentials c LEFT JOIN users u ON u.id=c.user_id
              WHERE u.id IS NULL OR length(c.password_hash)<>64 OR length(c.password_salt)<32 LIMIT 1""").fetchone() is None, "credentials")
        check(db.execute("""SELECT 1 FROM companion_batches b LEFT JOIN notes n ON n.id=b.note_id
              LEFT JOIN users u ON u.id=n.user_id
              WHERE n.id IS NULL OR u.id IS NULL LIMIT 1""").fetchone() is None, "ownership")
        check(db.execute("SELECT 1 FROM note_drafts WHERE length(body)>0 LIMIT 1").fetchone(), "draft")
        for (images,) in db.execute("SELECT images FROM companion_batches"):
            for item in json.loads(images):
                jpeg = base64.b64decode(item["image"].split(",", 1)[1], validate=True)
                check(jpeg.startswith(b"\xff\xd8\xff"), "jpeg")
    db.close()
    print("PASS authenticated in-memory restore, integrity, foreign keys, accounts, drafts, screenshot ownership and JPEG headers")


if __name__ == "__main__":
    try:
        drill(Path(sys.argv[1]))
    except Exception as exc:
        # Do not emit a traceback, file identifiers, user rows or raw input.
        print("FAIL in-memory restore", type(exc).__name__, "line", exc.__traceback__.tb_next.tb_lineno if exc.__traceback__.tb_next else 0)
        sys.exit(1)
