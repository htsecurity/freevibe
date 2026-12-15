"""Write the Finder layout to the mounted DMG only. Requires ds-store 1.3.4 and mac-alias 2.2.4."""
import sys
from pathlib import Path
from mac_alias import Alias
from ds_store import DSStore

base = Path(sys.argv[1])
back = Alias.for_file(str(base / ".background" / "Install.png")).to_bytes()
icvp = {
 "viewOptionsVersion": 1, "backgroundType": 2, "backgroundImageAlias": back,
 "gridOffsetX": 0.0, "gridOffsetY": 0.0, "gridSpacing": 100.0,
 "arrangeBy": "none", "labelOnBottom": True, "textSize": 14.0, "iconSize": 106.0,
 "showIconPreview": True, "showItemInfo": False, "scrollPositionX": 0.0, "scrollPositionY": 0.0,
}
bwsp = {
 "ShowStatusBar": False, "ShowPathbar": False, "ShowToolbar": False, "ShowTabView": False,
 "ShowSidebar": False, "SidebarWidth": 0, "WindowBounds": "{{170, 140}, {660, 426}}",
 "ContainerShowSidebar": False, "PreviewPaneVisibility": False,
}
with DSStore.open(str(base / ".DS_Store"), "w+") as ds:
 ds["."]["vSrn"] = ("long",1)
 ds["."]["vstl"] = ("type",b"icnv")
 ds["."]["bwsp"] = bwsp
 ds["."]["icvp"] = icvp
 ds["Freevibe.app"]["Iloc"] = (163,206)
 ds["Applications"]["Iloc"] = (497,206)
