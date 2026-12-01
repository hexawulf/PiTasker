#!/usr/bin/env python3
"""Paste an install snippet into a REAL interactive shell on a pseudo-terminal,
the way an operator does, and answer its y/N prompt (4.0 B3 tests).

    python3 tests/setup/paste-in-tty.py <bash|zsh> <snippet-file> <answer>

The snippet is sent as one bracketed paste, then Enter, then the answer, then
`echo __PASTE_STATUS__$?` so the caller learns the snippet's exit status and
that the operator's shell is still alive afterwards. Prints the terminal
output after the paste (ANSI stripped), then `STATUS=<n>` or `STATUS=dead`.
The environment is inherited: callers point PATH at the fake crontab and
HOME at a scratch dir. Standard library only.
"""
import os
import pty
import re
import select
import sys
import time

shell, snippet_file, answer = sys.argv[1], sys.argv[2], sys.argv[3]
argv = {"bash": ["bash", "--norc", "--noprofile", "-i"], "zsh": ["zsh", "-f", "-i"]}[shell]
snippet = open(snippet_file, "rb").read()

pid, fd = pty.fork()
if pid == 0:
    os.environ["PS1"] = "$ "
    os.execvp(argv[0], argv)

buf = b""


def read_until(pattern, timeout):
    """Read until `pattern` matches the output since `start`, or timeout."""
    global buf
    end = time.time() + timeout
    while time.time() < end:
        if pattern is not None and re.search(pattern, clean(buf[start:])):
            return True
        r, _, _ = select.select([fd], [], [], 0.1)
        if r:
            try:
                d = os.read(fd, 65536)
            except OSError:
                return False
            if not d:
                return False
            buf += d
    return pattern is None


def clean(b):
    return re.sub(r"\x1b\[[0-9;?]*[A-Za-z]|\r", "", b.decode("utf-8", "replace"))


start = 0
read_until(None, 0.5)
start = len(buf)
os.write(fd, b"\x1b[200~" + snippet + b"\x1b[201~")
read_until(None, 1.0)
# runtime output starts a line; the echoed paste has `echo "` before it
ran = r"(?m)^(Backup: /|REFUSING to install|NOTE: no base hash)"
if not re.search(ran, clean(buf[start:])):
    os.write(fd, b"\r")  # bracketed paste waits for Enter
start = len(buf)
# the snippet either asks, or refuses (a hash mismatch ends with "Reload…";
# an unreadable crontab with the error it got, then exit)
read_until(r"(?m)^Install this crontab\? \[y/N\] |^Reload the node in PiTasker and build again\.$|^REFUSING to install: the live crontab could not be read:\n.+\n", 15)
if not re.search(r"(?m)^REFUSING to install", clean(buf[start:])):
    # answer only a snippet that asks: a refusing one has exited already
    os.write(fd, answer.encode() + b"\r")
    read_until(r"(?m)^Installed\. The new crontab hash is:\n[0-9a-f]{64}|Not installed\. The backup stays: /", 15)
os.write(fd, b"echo __PASTE_STATUS__$?\r")
alive = read_until(r"__PASTE_STATUS__\d+", 10)
out = clean(buf[start:])
print(out)
m = re.findall(r"__PASTE_STATUS__(\d+)", out)
print(f"STATUS={m[-1]}" if alive and m else "STATUS=dead")
try:
    os.write(fd, b"exit\r")
    read_until(None, 0.5)
    os.kill(pid, 9)
except OSError:
    pass
