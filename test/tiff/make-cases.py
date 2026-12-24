"""Writes the TIFF cases of tiff.test.mjs with encoders other than the app's own library.

Needs numpy, Pillow, tifffile, imagecodecs and ImageMagick's `convert`. Run it in this folder.
The pixels follow the formulas that tiff.test.mjs repeats.
"""
import subprocess

import numpy as np
import tifffile
from PIL import Image

HEIGHT, WIDTH = 80, 90


def noise():
    values, state = [], 1
    for _ in range(HEIGHT * WIDTH):
        state = (state * 1103515245 + 12345) & 0x7FFFFFFF
        values.append(state >> 16 & 255)
    return np.array(values, "u1").reshape(HEIGHT, WIDTH)


rows, columns = np.mgrid[0:HEIGHT, 0:WIDTH]
rgb = np.stack([columns * 2, rows * 3, (rows + columns) % 256], -1).astype("u1")
tifffile.imwrite("lzw-dolu-tablo.tif", noise(), photometric="minisblack", compression="lzw")
tifffile.imwrite("lzw-karo.tif", rgb, photometric="rgb", compression="lzw", predictor=True, tile=(32, 64))

# A fax page whose first row starts with 100 white pixels.
fax = np.full((40, 1728), 255, "u1")
fax[:10, 100:700] = 0
fax[20:30, 300:900] = 0
# libtiff writes G3, with 1-D rows through ImageMagick and 2-D rows through Pillow.
subprocess.run(["convert", "-size", "1728x40", "-depth", "8", "gray:-", "-define", "tiff:rows-per-strip=40",
                "-define", "quantum:polarity=min-is-white", "-compress", "Fax", "fax-g3-1d.tif"], input=fax.tobytes(), check=True)
Image.fromarray(fax > 0).save("fax-g3-2d.tif", compression="group3", tiffinfo={292: 1})
