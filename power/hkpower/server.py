"""One request/response per line. Route even native solver output to stderr."""
import json
import os
import sys

from .tools import Tools


def main():
    output = os.fdopen(os.dup(1), "w", encoding="utf-8", newline="\n")
    os.dup2(2, 1)
    sys.stdin.reconfigure(encoding="utf-8")
    tools = Tools()
    for line in sys.stdin:
        request_id = None
        try:
            request = json.loads(line)
            request_id = request.get("id")
            result = tools.call(request["name"], request["args"])
            message = json.dumps(dict(id=request_id, result=result), allow_nan=False)
        except Exception as exc:
            message = json.dumps(dict(id=request_id, result=dict(
                status="error", reason=f"{type(exc).__name__}: {exc}")))
        print(message, file=output, flush=True)


if __name__ == "__main__":
    main()
