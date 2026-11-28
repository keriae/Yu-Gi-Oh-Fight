"""Mac o200k_base token budget, using the same bundled ranks and BPE rules."""
from __future__ import annotations

import base64
from functools import lru_cache
import heapq

import regex

from shared.paths import CONTENT

TOKENIZER_PATH = CONTENT / "ai/tokenizers/o200k_base.tiktoken"
ENCODING_NAME = "o200k_base"
PIECES = regex.compile(
    r"[^\r\n\p{L}\p{N}]?[\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}]*[\p{Ll}\p{Lm}\p{Lo}\p{M}]+(?i:'s|'t|'re|'ve|'m|'ll|'d)?"
    r"|[^\r\n\p{L}\p{N}]?[\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}]+[\p{Ll}\p{Lm}\p{Lo}\p{M}]*(?i:'s|'t|'re|'ve|'m|'ll|'d)?"
    r"|\p{N}{1,3}| ?[^\s\p{L}\p{N}]+[\r\n/]*|\s*[\r\n]+|\s+(?!\S)|\s+"
)


@lru_cache(maxsize=1)
def _ranks():
    with TOKENIZER_PATH.open(encoding="ascii") as source:
        return {base64.b64decode(token): int(rank)
                for token, rank in (line.split() for line in source)}


def _count_piece(piece, ranks):
    if piece in ranks:
        return 1
    length = len(piece)
    following = list(range(1, length + 1))
    previous = list(range(-1, length - 1))
    ends = list(range(1, length + 1))
    heap = []

    def offer(left):
        if left < 0 or not ends[left] or following[left] >= length:
            return
        right = following[left]
        rank = ranks.get(piece[left:ends[right]])
        if rank is not None:
            heapq.heappush(heap, (rank, left, right, ends[left], ends[right]))

    for index in range(length - 1):
        offer(index)
    count = length
    while heap:
        _, left, right, left_end, right_end = heapq.heappop(heap)
        if ends[left] != left_end or following[left] != right or ends[right] != right_end:
            continue
        ends[left], following[left], ends[right] = ends[right], following[right], 0
        if following[left] < length:
            previous[following[left]] = left
        count -= 1
        offer(previous[left])
        offer(left)
    return count


@lru_cache(maxsize=32)
def count_tokens(text):
    if not text:
        return 0
    # .NET Encoding.UTF8 and browser TextEncoder replace invalid UTF-16 with
    # U+FFFD, and combine explicit surrogate pairs before tokenization.
    if any(0xD800 <= ord(character) <= 0xDFFF for character in text):
        text = text.encode("utf-16-le", errors="surrogatepass").decode("utf-16-le", errors="replace")
    ranks = _ranks()
    count = consumed = 0
    for match in PIECES.finditer(text):
        if match.start() > consumed:
            count += len(text[consumed:match.start()].encode("utf-8", errors="replace"))
        count += _count_piece(match.group().encode("utf-8", errors="replace"), ranks)
        consumed = match.end()
    if consumed < len(text):
        count += len(text[consumed:].encode("utf-8", errors="replace"))
    return count
