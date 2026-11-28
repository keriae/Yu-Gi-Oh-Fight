"""The 80-byte card record used by the pinned desktop-compatible OCG ABI.

This is a binary contract, independent of platform library paths and probes.
It also covers the Linux server core built by tools.web.build_core.
"""
import ctypes


class CardData(ctypes.Structure):
    _fields_ = [("code", ctypes.c_uint32), ("alias", ctypes.c_uint32),
                ("setcodes", ctypes.c_uint16 * 16), ("type", ctypes.c_uint32),
                ("level", ctypes.c_uint32), ("attribute", ctypes.c_uint32),
                ("race", ctypes.c_uint32), ("atk", ctypes.c_int32),
                ("defense", ctypes.c_int32), ("lscale", ctypes.c_uint32),
                ("rscale", ctypes.c_uint32), ("link_marker", ctypes.c_uint32),
                ("rule_code", ctypes.c_uint32)]


CARD_DATA_SIZE = 80
CARD_DATA_OFFSETS = {"code": 0, "alias": 4, "setcodes": 8, "type": 40,
                     "level": 44, "attribute": 48, "race": 52, "atk": 56,
                     "defense": 60, "lscale": 64, "rscale": 68,
                     "link_marker": 72, "rule_code": 76}


def card_data_layout():
    """Return the active ctypes layout for compatibility verification."""
    return {"size": ctypes.sizeof(CardData),
            "offsets": {name: getattr(CardData, name).offset
                        for name in CARD_DATA_OFFSETS}}


if card_data_layout() != {"size": CARD_DATA_SIZE, "offsets": CARD_DATA_OFFSETS}:
    raise RuntimeError("Native card record does not match the desktop-compatible ABI")
