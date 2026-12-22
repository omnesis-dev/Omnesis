# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

"""Regenerate the Finder assets offline. Distribution uses only the resulting files."""

from io import BytesIO
from pathlib import Path

import cairosvg
from ds_store import DSStore
from mac_alias import ALIAS_KIND_FILE, ALIAS_NO_CNID, Alias, TargetInfo, VolumeInfo
from mac_alias.utils import mac_epoch
from PIL import Image

here = Path(__file__).resolve().parent
volume = "Omnesis"
background = ".install.tiff"

# Keep all paths on the mounted volume. Its inode numbers and creation dates
# aren't known until hdiutil builds the filesystem, so use a path-based alias.
image = Alias()
image.volume = VolumeInfo(volume, mac_epoch, b"H+", 0, 0, b"\0\0", posix_path=f"/Volumes/{volume}")
image.target = TargetInfo(
    ALIAS_KIND_FILE, background, 2, ALIAS_NO_CNID, mac_epoch, b"\0" * 4, b"TIFF",
    folder_name=volume, carbon_path=f"{volume}:{background}".encode(), posix_path=f"/{background}",
)

with DSStore.open(str(here / "installer.dsstore"), "w+") as layout:
    root = layout["."]
    root["vSrn"] = ("long", 1)
    root["icvl"] = ("type", b"icnv")
    root["bwsp"] = {
        "WindowBounds": "{{180, 160}, {520, 286}}",
        "ContainerShowSidebar": False,
        "ShowSidebar": False,
        "ShowToolbar": False,
        "ShowStatusBar": False,
        "ShowPathbar": False,
        "ShowTabView": False,
        "PreviewPaneVisibility": False,
    }
    root["icvp"] = {
        "viewOptionsVersion": 1,
        # Finder ignores the whole icon-view record without these fallback channels,
        # even when the view uses an image as its background.
        "backgroundColorRed": 1.0,
        "backgroundColorGreen": 1.0,
        "backgroundColorBlue": 1.0,
        "backgroundType": 2,
        "backgroundImageAlias": image.to_bytes(),
        "arrangeBy": "none",
        "showIconPreview": True,
        "showItemInfo": False,
        "labelOnBottom": True,
        "textSize": 13.0,
        "iconSize": 96.0,
        "gridSpacing": 100.0,
        "gridOffsetX": 0.0,
        "gridOffsetY": 0.0,
        "scrollPositionX": 0.0,
        "scrollPositionY": 0.0,
    }
    layout["Omnesis.app"]["Iloc"] = (116, 137)
    layout["Applications"]["Iloc"] = (404, 137)

mark = (here.parent.parent / "assets/brand/omnesis-mark-blue.svg").read_text().strip()
art = f"""
<svg xmlns="http://www.w3.org/2000/svg" width="520" height="256" viewBox="0 0 520 256">
  <defs>
    <linearGradient id="sky" x2="1" y2="1">
      <stop stop-color="#edf5ff"/><stop offset=".5" stop-color="#fafcff"/>
      <stop offset="1" stop-color="#e2efff"/>
    </linearGradient>
  </defs>
  <rect width="520" height="256" fill="url(#sky)"/>
  <path d="M-12 73L118 -19 M-12 86L118 -6 M-12 99L118 7
           M412 267L542 175 M412 280L542 188 M412 293L542 201"
        stroke="#1f6feb" stroke-width="5" stroke-opacity=".08"/>
  <g transform="translate(109 25) scale(.036)">{mark[mark.index('<path'):mark.index('</svg>')]}</g>
  <text x="153" y="49" font-family="Lato" font-weight="bold" font-size="19"
        fill="#182b48">Drag Omnesis to Applications</text>
  <path d="M220 137H300 M281 118L300 137L281 156"
        stroke="#1f6feb" fill="none" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
"""
# Both representations have the same size in Finder points.
def render(scale):
    raster = cairosvg.svg2png(bytestring=art.encode(), scale=scale)
    result = Image.open(BytesIO(raster)).convert("RGB")
    tagged = BytesIO()
    result.save(tagged, format="TIFF", dpi=(72 * scale, 72 * scale))
    return Image.open(tagged)


render(1).save(here / "installer.tiff", save_all=True, append_images=[render(2)], compression="tiff_lzw")
