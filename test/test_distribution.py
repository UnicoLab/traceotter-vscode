"""Check the exact Marketplace asset and the packager's size and format guards."""

from pathlib import Path
import struct
import unittest

from scripts.verify_vsix import verify_icon


class DistributionTests(unittest.TestCase):
    def test_release_icon(self):
        image = Path("media/icon.png").read_bytes()
        verify_icon(image)
        with self.assertRaisesRegex(ValueError, "exceeds"):
            verify_icon(image.ljust(1024 * 1024 + 1, b"0"))
        with self.assertRaisesRegex(ValueError, "PNG"):
            verify_icon(b"not an image")
        for size in [(256, 200), (64, 64)]:
            with self.assertRaisesRegex(ValueError, "square"):
                verify_icon(image[:16] + struct.pack(">II", *size) + image[24:])
