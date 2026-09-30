"""Linear-time XML comment stripping (a regex with DOTALL is quadratic on unterminated comments)."""

from __future__ import annotations


def strip_xml_comments(text: str, keep_newlines: bool = False) -> str:
    """Remove <!-- ... -->; an unterminated comment runs to the end of the text."""
    out: list[str] = []
    pos = 0
    while True:
        start = text.find("<!--", pos)
        if start < 0:
            out.append(text[pos:])
            return "".join(out)
        end = text.find("-->", start + 4)
        stop = len(text) if end < 0 else end + 3
        out.append(text[pos:start])
        out.append("\n" * text.count("\n", start, stop) if keep_newlines else " ")
        pos = stop
