"""Step 2: Evolutionary UI Design Tournament for Navidrome's custom web player (ideas #2).

Generates N distinct interactive HTML/CSS design prototypes for a Navidrome screen
using Featherless, builds a local Left-vs-Right pairwise voting arena in Firefox,
and evolves the top winners into Round 2+ via crossover and mutation.

Supported screens:
  - dj-hud  : Live DJ Transition HUD (blend countdown, EQ/stem cues, Why?, thumbs up/down)
  - stage   : Full-screen Now Playing Stage (cover art, synced lyrics, ambient controls)
  - picks   : Picks for You / Download album wall (clean metadata & Find action, NO AI liner notes)
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import re
import sys
import time
from pathlib import Path
from typing import Any

from .client import FeatherlessClient

DEFAULT_OUT_DIR = Path.home() / "hdd" / "djanalysis" / "featherless" / "ui-tournament"
DEFAULT_CACHE_DIR = Path.home() / "hdd" / "djanalysis" / "cache"
DEFAULT_UI_MODEL = "google/gemma-4-31B-it"

DESIGN_DIRECTIONS: list[tuple[str, str]] = [
    ("Hardware Tactile (Braun / Teenage Engineering)", "Crisp physical knobs/LEDs, matte dark chassis, precision hairline dividers, high-contrast amber/coral status dots, zero visual fluff."),
    ("Swiss Editorial Grid", "Strict typographic hierarchy, asymmetric grid, large tabular numbers for BPM/countdown, restrained monochrome + one sharp accent."),
    ("Frosted Vinyl Glass", "Layered translucent dark glass panels softly tinted by album art hues, subtle specular rim light, floating depth without clutter."),
    ("Studio Oscilloscope Precision", "Dark studio-monitor surface, crisp thin-line EQ/energy curve readouts, calm emerald/sky telemetry pills, uncluttered controls."),
    ("OLED Whisper Minimal", "True near-black canvas, generous negative space, whisper-quiet secondary metadata, single bold focal action."),
    ("Japanese Kissaten Hi-Fi", "Warm charcoal & smoked bronze palette, subtle analog VU-meter warmth, serene spacing, tactile serif/sans pairing."),
    ("Kinetic Poster Typography", "Expressive oversized track/artist type as the layout spine, bold visual rhythm, crisp compact transport controls."),
    ("Compact Cockpit Strip", "Ultra-efficient single-glance horizontal layout tuned for peripheral vision while working—every cue readable in <1 second."),
    ("Ambient Cinema Stage", "Deep blurred atmospheric backdrop, centered sculptural cover framing, floating translucent controls that recede when idle."),
    ("Monochrome Ink & Signal", "Pure neutral grays and crisp white ink; color appears ONLY on active mix state or thumbs-up/down confirmation."),
    ("Modular Patchbay", "Subtle connected signal blocks (Deck A -> Blend -> Deck B) showing EQ/filter handover clearly as a clean horizontal flow."),
    ("Soft Tactile Pill Deck", "Friendly rounded dark hardware pills, recessed track wells, gentle inner shadows, effortless thumb/mouse targets."),
]

STUDIO_NOIR_DIRECTIONS: list[tuple[str, str]] = [
    ("Asymmetric Notebook Split", "Left column (34%): calm square cover, crisp title/artist, minimal hairline scrubber & transport. Right column (66%): wide open synced lyrics stream with generous outer padding (48px+), active line in #eaeaed with a thin 2px #98a2eb left margin mark, inactive lines in #6a6a73."),
    ("Centered Editorial Column", "Single focused 760px notebook column centered on #19191b with 56px top/bottom breathing room: compact horizontal cover + title header at top, clean open synced lyrics stream below with zero card borders, whisper-quiet hairline transport anchored at bottom."),
    ("Reading-First Lyrics Focus", "Lyrics own the center canvas with generous 1.8 line-height and wide horizontal margins; small quiet album cover + track title pinned top-left, subtle Original / English toggle top-right, whisper-quiet scrubber bar at bottom that fades to low opacity until hovered."),
    ("Gallery Matte Frame", "Left half: large museum-proportioned square cover sitting directly on matte #19191b with huge breathing room and zero shadow/glow. Right half: clean typographic track block, compact next-up line, quiet hairline progress bar, and a calm scrollable lyrics list below a single 1px divider."),
    ("Bilingual Parallel Columns", "Top header strip with small cover, title, artist, and quiet DJ badge separated by one subtle 1px hairline. Center: side-by-side Original (muted #9b9ba4) and English (chalk #eaeaed) synced lyrics columns with generous column gap and zero boxes. Bottom: minimal hairline scrubber & transport."),
    ("Ultra-Quiet Focus Mode", "Maximum negative space on #19191b: centered cover + crisp title, only the active lyric line (#eaeaed) plus 2 soft neighbor lines (#6a6a73) visible in calm focus, and a thin 2px hairline scrubber + muted transport icons that brighten only on hover."),
]

STUDIO_NOIR_CORE_RULES: list[str] = [
    "FOLLOW THE `tir` STUDIO NOIR NOTEBOOK DESIGN SYSTEM STRICTLY (zero AI slop, zero garish colors):",
    "EXACT PALETTE ONLY: matte charcoal ground #19191b, recessed surface #131315 (subtle inputs/scrubber well), quiet surface #212124 (ONLY on active buttons/pills—never wrap text, lyrics, or lists in boxes), hairline borders rgba(240, 240, 244, 0.085) (booktabs horizontal rules only where earned), chalk primary ink #eaeaed, body ink #c3c3c9, muted metadata #9b9ba4, subtle labels #8e8e98, faint inactive ink #6a6a73.",
    "SEMANTIC ACCENTS (SPARINGLY ONLY): muted periwinkle #98a2eb for active playback/scrubber/active DJ signal, calm jade #6dc79e for thumbs-up/matched key, warm ochre #e3ba69 for low-confidence/warning, muted coral #e58795 for thumbs-down. NEVER flood backgrounds with color.",
    "STRICT BANS: ZERO gradients anywhere, ZERO radial ambient glows, ZERO neon/saturated colors, ZERO drop shadows on page content, ZERO bordered boxes around track rows, lyrics, or metadata.",
    "GENEROUS WHITESPACE & TYPOGRAPHY: strict 4px/8px spatial scale, generous breathing room, crisp system sans (-apple-system, BlinkMacSystemFont, 'SF Pro Text', Inter, system-ui), tabular-nums monospace for BPM, Camelot keys, durations, and countdowns.",
    "ALBUM ARTWORK: tasteful, restrained geometric/editorial inline SVG artwork in muted charcoal, warm stone, off-white, and subtle editorial pigments (NO neon rainbows).",
    "Strictly NO AI-written commentary, descriptions, or liner notes anywhere.",
]

STUDIO_NOIR_APP_DIRECTIONS: list[tuple[str, str]] = [
    ("Editorial Notebook (Left Rail + Open Tracklist + Right Queue)", "Quiet 200px left nav rail separated by a single 1px hairline; open matte #19191b album hero + booktabs hairline tracklist in center with generous margins; slim 300px right Queue | Lyrics drawer; calm hairline-bordered bottom player bar + compact DJ strip."),
    ("Top-Bar Minimal (No Sidebar, Wide Listening Canvas)", "Replace the left sidebar with a single whisper-quiet 48px top bar (Library · Albums · Playlists · Download + `/` Omnibar) so the entire width breathes; album header + crisp track table centered in a clean 980px measure; slim floating bottom player + DJ pill."),
    ("Split Library + Inspector", "Left 220px quiet nav + playlist list; center album grid / tracklist with generous row padding and zero box borders; right 320px collapsible Now Playing / Queue / Lyrics notebook column separated by one 1px hairline; ultra-minimal bottom transport strip."),
    ("Ultra-Quiet Reference Reader", "Maximum blank-paper restraint: monochrome chalk/muted typography throughout, color appears ONLY on the playing track indicator and active DJ blend progress; crisp tabular BPM/Key/Duration columns, whisper-quiet transport chrome that brightens on hover."),
]

STUDIO_NOIR_DJ_DIRECTIONS: list[tuple[str, str]] = [
    ("Whisper-Quiet Hairline Pill", "Ultra-slim ~38px floating pill 8px above the bottom PlayerBar on #212124 with 1px hairline border: tiny dual covers, outgoing -> incoming titles, tabular '8-bar EQ · 4 left', subtle 2px periwinkle blend line along bottom edge, quiet Why? button, crisp inline thumbs."),
    ("Two-Row Precision Strip", "Compact ~52px floating strip above the PlayerBar: top micro-row shows outgoing -> incoming tracks + BPM/key lock + thumbs; bottom hairline row shows live bar countdown + clean 3-band EQ / stem handover status + Why? popover trigger."),
    ("Integrated PlayerBar Top Seam", "DJ Transition HUD seamlessly docked as a quiet 34px top header strip joined by a single 1px hairline to the 76px PlayerBar (one calm unified dock instead of two competing floating pills), with upward Why? breakdown popover."),
    ("Right-Aligned Companion Dock", "Compact ~44px Studio Noir status bar aligned cleanly above the right/center of the PlayerBar leaving the left album tracklist wide open; tabular countdown, subtle jade key-lock dot, clean Why? toggle, effortless thumbs."),
]

STUDIO_NOIR_PICKS_DIRECTIONS: list[tuple[str, str]] = [
    ("Quiet Record-Store Grid", "Generous matte #19191b canvas with 4-column album art grid (zero card borders—square artwork sits directly on #19191b with crisp title, muted artist/year, 1 quiet 'Because you play' line, and a hairline Find button that appears clearly on hover)."),
    ("Booktabs Editorial List", "Calm horizontal booktabs rows (56px cover, bold title, artist, year, seed artists, short tags, right-aligned crisp Find button) with generous row height and 1px hairlines—reads like a curated music catalogue."),
    ("Featured Row + Quiet Shelf", "Top row highlights 3 consensus picks with slightly larger matte covers and wide whitespace; below a single 1px hairline sits a clean 5-column shelf of remaining picks, filter segmented control at top, zero card chrome."),
    ("Two-Column Split with Queue Rail", "Left 72%: spacious 3-column album grid with filter chips and Find buttons. Right 28% separated by one hairline: live Downloads queue showing active track progress in tabular monospace."),
]

SCREEN_BRIEFS: dict[str, dict[str, Any]] = {
    "dj-hud": {
        "name": "Navidrome DJ Transition HUD (In Context)",
        "viewport": "1360x540",
        "default_layout": "stacked",
        "requirements": [
            "MUST render in realistic Navidrome desktop context at TRUE PROPORTIONAL SCALE — NOT a giant full-screen widget.",
            "Background chrome (quiet, low-contrast, recessed): slim left sidebar (Albums, Songs, Artists, Playlists, Download), top bar with `/` Omnibar, and a dim dark album/tracklist page (Jamie xx — In Colour) filling the viewport behind the dock.",
            "Fixed at bottom (bottom: 12px): a realistic 78px-tall frosted-glass floating PlayerBar (left: 48px cover + title/artist, center: play/pause + scrubber with highlighted mix-out zone, right: spinning DJ disc icon + Lyrics/Queue + Volume).",
            "THE FOCAL DESIGN — floating 8px directly ABOVE the 78px PlayerBar, centered horizontally: the compact DJ Transition HUD (TRUE SIZE: roughly 36px to 60px tall, compact ~12px–13px typography, fits cleanly as a sleek floating pill/strip without obscuring the tracklist above).",
            "Inside the compact DJ Transition HUD: outgoing -> incoming mini-covers/titles, BPM/Camelot key lock, transition type + live bar countdown ('8-bar EQ blend · 4 bars left'), live mix progress indicator, compact 'Why?' button, and inline thumbs-up / thumbs-down buttons for song & transition.",
            "Clicking 'Why?' opens a compact popover anchored UPWARD above the HUD showing structured score pills (Tempo, Key 8A->8A, Style overlap, Lyric mood) — closes on click outside.",
            "Interactive vanilla JS: Play/Pause animates the live bar countdown & scrubber through the mix-out zone; 'Why?' toggles the upward popover; thumbs highlight cleanly.",
            "Strictly NO oversized hero cards, NO giant fonts, and NO AI-written paragraphs or editorial liner notes.",
        ],
    },
    "stage": {
        "name": "Navidrome Now Playing Stage",
        "viewport": "1200x760",
        "requirements": [
            "Full-screen ambient listening view with album artwork (styled CSS/SVG geometric cover art, no broken external image URLs).",
            "Clear track title, artist, album, DJ mode active badge, and subtle next-up preview pill.",
            "Synced lyrics column with active line highlight, past/upcoming fade, and a clean Original / Translated toggle for non-English lyrics.",
            "Minimal floating scrubber, transport controls, and volume control that feel calm and uncluttered.",
            "Interactive with vanilla JS: clicking lyrics lines or Play/Pause advances the active lyric line; clicking Original/Translated swaps sample Spanish/English lines.",
            "Strictly NO AI-written commentary or liner notes.",
        ],
    },
    "stage-tir": {
        "name": "Navidrome Now Playing Stage (Studio Noir / tir)",
        "viewport": "1280x760",
        "directions": "studio-noir-stage",
        "requirements": STUDIO_NOIR_CORE_RULES + [
            "FUNCTIONAL ELEMENTS: track title, artist, album, subtle DJ mode indicator + quiet next-up track line, synced lyrics (real Spanish/English sample lines from ROSALÍA or C. Tangana) with active line highlight and a clean Original / Translated segmented toggle, plus whisper-quiet scrubber, transport, and volume controls.",
            "INTERACTIVE VANILLA JS: Play/Pause advances active lyric line & scrubber smoothly; clicking any lyric line seeks to it; Original / Translated toggle switches lyrics cleanly.",
        ],
    },
    "dj-hud-tir": {
        "name": "Navidrome DJ Transition HUD (Studio Noir / tir)",
        "viewport": "1360x560",
        "default_layout": "stacked",
        "directions": "studio-noir-dj",
        "requirements": STUDIO_NOIR_CORE_RULES + [
            "MUST render inside a realistic Studio Noir Navidrome desktop app at TRUE PROPORTIONAL SCALE (NOT a giant widget): quiet 200px left nav rail, top `/` Omnibar, open matte #19191b album/tracklist backdrop with booktabs hairlines, and a calm 76px bottom PlayerBar.",
            "THE FOCAL DESIGN — compact Studio Noir DJ Transition HUD (~34px–54px tall, ~12px–13px type) floating 8px directly above or cleanly seamed to the bottom PlayerBar.",
            "Inside the compact HUD: tiny dual covers, outgoing -> incoming track names, tabular BPM + Camelot key lock (e.g. 128 BPM · 8A→8A), transition label + live bar countdown ('8-bar EQ blend · 4 bars left'), hairline mix progress indicator, quiet 'Why?' trigger, and crisp inline thumbs up/down for song & transition.",
            "Clicking 'Why?' opens a clean matte #27272b hairline popover UPWARD above the HUD with tabular score breakdown (Tempo, Key, Sound, Lyric mood).",
            "Interactive vanilla JS: Play/Pause animates the bar countdown & scrubber; 'Why?' toggles the upward popover; thumbs highlight cleanly in jade/coral.",
        ],
    },
    "app-tir": {
        "name": "Navidrome Full App Redesign (Studio Noir / tir)",
        "viewport": "1360x820",
        "directions": "studio-noir-app",
        "requirements": STUDIO_NOIR_CORE_RULES + [
            "COMPLETE NAVIDROME DESKTOP APP REDESIGN on one calm matte-charcoal #19191b sheet: navigation (Albums, Songs, Artists, Playlists, Download), `/` Omnibar search input, main Album Detail view (Jamie xx — In Colour with restrained cover art, clean metadata, Play / Start DJ Mix actions, and booktabs hairline track table with tabular BPM/Key/Duration), right-side toggleable Queue | Lyrics notebook panel, and bottom PlayerBar + compact DJ Transition strip.",
            "INTERACTIVE VANILLA JS: clicking a track highlights it as playing and updates the bottom PlayerBar; clicking Queue / Lyrics switches the right panel; clicking DJ Mode toggles the compact DJ Transition HUD strip; typing in the `/` Omnibar filters tracks live.",
        ],
    },
    "picks-tir": {
        "name": "Navidrome Picks for You / Download Wall (Studio Noir / tir)",
        "viewport": "1280x760",
        "directions": "studio-noir-picks",
        "requirements": STUDIO_NOIR_CORE_RULES + [
            "Clean Studio Noir album discovery page inside Navidrome's Download view (using real verified picks like Arca — KiCk i, LORN — Vessel, FKA twigs — MAGDALENE, Low — I Could Live in Hope, Flying Lotus — Cosmogramma, CAN — Tago Mago).",
            "Each album shows restrained geometric SVG cover art, Album Title, Artist, Year, quiet 'Because you play: ...' metadata, subtle genre tags, and a crisp hairline 'Find' button that toggles to a calm 'Queued' state on click.",
            "Includes quiet segmented filter controls at top (All, Consensus 2+, Electronic, Deep Cuts) and a live search input.",
        ],
    },
    "picks": {
        "name": "Navidrome Picks for You / Download Wall",
        "viewport": "1200x760",
        "requirements": [
            "Clean album discovery wall above the downloads queue in Navidrome.",
            "Each album card shows stylized CSS/SVG cover art, Album Title, Artist, Year, 2-3 short genre/scene tags, a compact 'Because you play: <artist>' pill, and a crisp 'Find' button.",
            "Includes filter chips at the top (All, Electronic, Post-Rock/Ambient, Spanish/Global, Deep Cuts) and a dismiss/skip action per card.",
            "Interactive with vanilla JS: clicking filter chips filters the wall; clicking 'Find' shows a clean inline download-queued state.",
            "STRICT RULE: NO AI-written paragraphs, descriptions, or liner notes anywhere on the page—purely structured metadata and crisp visual browsing.",
        ],
    },
}

HTML_SYSTEM = (
    "You are an expert product designer building a single self-contained HTML5 prototype "
    "(inline <style> and inline <script>, zero external URLs or CDN links). "
    "Output ONLY raw valid HTML starting with <!DOCTYPE html> and ending with </html>. "
    "No markdown code fences, no commentary."
)


def sample_library_tracks(cache_dir: Path, limit: int = 8) -> list[dict[str, Any]]:
    """Pull a few real tracks from the local djanalysis cache so prototypes use real library data."""
    tracks: list[dict[str, Any]] = []
    if not cache_dir.exists():
        return [
            {"artist": "Jamie xx", "title": "Hold Tight", "album": "In Colour", "bpm": 128.0, "key": "8A"},
            {"artist": "ROSALÍA", "title": "SAOKO", "album": "MOTOMAMI", "bpm": 100.0, "key": "6A"},
            {"artist": "Tim Hecker", "title": "Virginal II", "album": "Virgins", "bpm": 88.0, "key": "4A"},
            {"artist": "Tinariwen", "title": "Sastanàqqàm", "album": "Elwan", "bpm": 112.0, "key": "10A"},
        ]
    seen_artists: set[str] = set()
    for p in sorted(cache_dir.glob("*.json")):
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
            src = d.get("source") or {}
            artist = str(src.get("artist") or "").strip()
            title = str(src.get("title") or "").strip()
            album = str(src.get("album") or "").strip()
            if not artist or not title or artist.lower() in seen_artists:
                continue
            seen_artists.add(artist.lower())
            tracks.append(
                {
                    "artist": artist,
                    "title": title,
                    "album": album,
                    "bpm": round(float(d.get("bpm") or 120.0), 1),
                    "key": (d.get("key") or {}).get("camelot") or "8A",
                    "styles": [s[0] for s in (d.get("styles") or [])[:2] if isinstance(s, list) and s],
                }
            )
            if len(tracks) >= limit:
                break
        except Exception:
            continue
    return tracks


def extract_html(raw: str) -> str:
    """Strip reasoning blocks or markdown fences and return a clean HTML document."""
    cleaned = re.sub(r"<think>.*?</think>", "", raw, flags=re.S).strip()
    fence = re.search(r"```(?:html)?\s*(<!DOCTYPE html>.*?</html>)\s*```", cleaned, flags=re.S | re.I)
    if fence:
        return fence.group(1).strip()
    start = re.search(r"<!DOCTYPE html>|<html\b", cleaned, flags=re.I)
    end = cleaned.lower().rfind("</html>")
    if start and end != -1:
        return cleaned[start.start() : end + len("</html>")].strip()
    raise ValueError(f"Output did not contain complete HTML document: {cleaned[:200]!r}")


def build_round1_prompt(screen: str, direction_name: str, direction_notes: str, tracks: list[dict[str, Any]]) -> str:
    brief = SCREEN_BRIEFS[screen]
    reqs = "\n".join(f"- {r}" for r in brief["requirements"])
    return (
        f"Design a bold, polished, interactive prototype for: {brief['name']}\n"
        f"Target viewport: {brief['viewport']} (responsive, fits cleanly without awkward scrollbars).\n\n"
        f"Visual Direction: {direction_name}\n"
        f"Direction Guidance: {direction_notes}\n\n"
        f"Functional Requirements:\n{reqs}\n\n"
        f"Real tracks from the user's library to populate the mockup:\n{json.dumps(tracks, ensure_ascii=False)}\n\n"
        "Craft rules:\n"
        "- Self-contained single HTML file (inline CSS + inline vanilla JS). Zero external fonts/images/CDNs.\n"
        "- Use tasteful inline SVG or CSS art for album covers so every cover looks sharp and intentional.\n"
        "- High legibility, restrained color palette, generous breathing room, real interactive controls.\n"
        "- Return ONLY the raw HTML starting with <!DOCTYPE html>."
    )


def build_evolve_prompt(
    screen: str,
    mode: str,
    parents: list[dict[str, Any]],
    user_notes: str,
    mutation_goal: str,
) -> str:
    brief = SCREEN_BRIEFS[screen]
    reqs = "\n".join(f"- {r}" for r in brief["requirements"])
    parent_blocks = []
    for i, p in enumerate(parents, 1):
        # Keep parent HTML bounded so context stays crisp even on 32k models.
        html_excerpt = p["html"][:9000]
        parent_blocks.append(f"=== PARENT {i}: {p['name']} ({p['id']}) ===\n{html_excerpt}")
    parents_text = "\n\n".join(parent_blocks)

    return (
        f"You are evolving Round 2+ UI designs for: {brief['name']}\n"
        f"Evolution mode: {mode}\n"
        f"Specific design goal: {mutation_goal}\n"
        f"User preference notes from prior round: {user_notes or '(none provided)'}\n\n"
        f"Functional Requirements:\n{reqs}\n\n"
        f"{parents_text}\n\n"
        "Produce ONE new, noticeably stronger standalone HTML5 prototype combining the best traits "
        "of the parent(s) while executing the specific design goal cleanly. "
        "Zero external links, zero AI liner notes. Return ONLY raw HTML starting with <!DOCTYPE html>."
    )


def render_arena_html(screen: str, round_num: int, variants: list[dict[str, Any]]) -> str:
    """Build a self-contained interactive pairwise voting arena for Firefox (Side-by-Side or Stacked)."""
    brief = SCREEN_BRIEFS[screen]
    default_layout = brief.get("default_layout", "split")
    variants_json = json.dumps(
        [{"id": v["id"], "name": v["name"], "file": v["file"], "direction": v["direction"]} for v in variants],
        ensure_ascii=False,
    )
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>UI Tournament — {brief['name']} (Round {round_num})</title>
<style>
  :root {{
    --bg: #0c0e14; --surface: #141822; --surface-2: #1b202e;
    --border: #283044; --text: #edf2f9; --muted: #94a0b8;
    --accent: #7c9cff; --green: #3ddc97; --amber: #f5b942;
  }}
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  body {{
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    background: var(--bg); color: var(--text); height: 100vh;
    display: flex; flex-direction: column; overflow: hidden;
  }}
  header {{
    display: flex; align-items: center; justify-content: space-between; gap: 14px;
    padding: 10px 18px; background: var(--surface); border-bottom: 1px solid var(--border);
  }}
  .title-wrap h1 {{ font-size: 0.98rem; font-weight: 700; }}
  .title-wrap span {{ font-size: 0.78rem; color: var(--muted); }}
  .controls {{ display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }}
  button {{
    background: var(--surface-2); color: var(--text); border: 1px solid var(--border);
    padding: 6px 11px; border-radius: 8px; cursor: pointer; font-size: 0.8rem; font-weight: 600;
  }}
  button:hover {{ border-color: var(--accent); }}
  button.primary {{ background: var(--accent); color: #0a0d14; border-color: var(--accent); }}
  button.win {{ background: rgba(61,220,151,0.16); color: var(--green); border-color: rgba(61,220,151,0.45); }}
  main {{
    flex: 1; display: grid; grid-template-columns: 1fr 1fr; gap: 10px;
    padding: 10px; min-height: 0;
  }}
  main.is-stacked {{
    grid-template-columns: 1fr;
    grid-template-rows: 1fr 1fr;
  }}
  .pane {{
    display: flex; flex-direction: column; background: var(--surface);
    border: 1px solid var(--border); border-radius: 12px; overflow: hidden; min-height: 0;
  }}
  .pane-bar {{
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 7px 12px; background: var(--surface-2); border-bottom: 1px solid var(--border);
  }}
  .pane-meta strong {{ font-size: 0.86rem; display: block; }}
  .pane-meta small {{ font-size: 0.74rem; color: var(--muted); }}
  iframe {{ flex: 1; width: 100%; border: 0; background: #0b0d12; }}
  footer {{
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 9px 18px; background: var(--surface); border-top: 1px solid var(--border);
    font-size: 0.8rem; color: var(--muted);
  }}
  input#note {{
    flex: 1; max-width: 520px; background: var(--surface-2); color: var(--text);
    border: 1px solid var(--border); border-radius: 8px; padding: 6px 11px; font-size: 0.8rem;
  }}
  #boardModal {{
    display: none; position: fixed; inset: 0; background: rgba(6,8,12,0.82);
    align-items: center; justify-content: center; padding: 24px; z-index: 20;
  }}
  #boardModal.open {{ display: flex; }}
  .modal-card {{
    background: var(--surface); border: 1px solid var(--border); border-radius: 14px;
    max-width: 720px; width: 100%; max-height: 85vh; overflow: auto; padding: 20px;
  }}
  .modal-card h2 {{ font-size: 1.05rem; margin-bottom: 10px; }}
  table {{ width: 100%; border-collapse: collapse; font-size: 0.85rem; margin-bottom: 14px; }}
  th, td {{ text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); }}
  th {{ color: var(--muted); font-size: 0.76rem; text-transform: uppercase; }}
  pre#exportJson {{
    background: var(--bg); border: 1px solid var(--border); border-radius: 8px;
    padding: 10px; font-size: 0.76rem; max-height: 180px; overflow: auto; color: var(--green);
  }}
</style>
</head>
<body>
<header>
  <div class="title-wrap">
    <h1>{brief['name']} — Round {round_num} Arena</h1>
    <span id="status">Loading variants...</span>
  </div>
  <div class="controls">
    <button id="layoutBtn" onclick="toggleLayout()" title="Shortcut: L">Layout</button>
    <button onclick="skipPair()" title="Shortcut: S">Skip (S)</button>
    <button onclick="openBoard()">Leaderboard &amp; Export</button>
    <button class="primary" onclick="downloadWinners()">Save Winners JSON</button>
  </div>
</header>

<main id="arenaMain" class="{'is-stacked' if default_layout == 'stacked' else ''}">
  <section class="pane">
    <div class="pane-bar">
      <div class="pane-meta">
        <strong id="leftName">—</strong>
        <small id="leftDir">—</small>
      </div>
      <div style="display:flex;gap:6px;">
        <button onclick="openTab('left')">Pop out</button>
        <button class="win" id="pickLeftBtn" onclick="pick('left')">Pick A (← / A)</button>
      </div>
    </div>
    <iframe id="leftFrame"></iframe>
  </section>

  <section class="pane">
    <div class="pane-bar">
      <div class="pane-meta">
        <strong id="rightName">—</strong>
        <small id="rightDir">—</small>
      </div>
      <div style="display:flex;gap:6px;">
        <button onclick="openTab('right')">Pop out</button>
        <button class="win" id="pickRightBtn" onclick="pick('right')">Pick B (→ / D)</button>
      </div>
    </div>
    <iframe id="rightFrame"></iframe>
  </section>
</main>

<footer>
  <input id="note" type="text" placeholder="Optional quick note before picking (e.g. 'cleaner pill height, sharper countdown')..." />
  <span>Keys: <strong>A / ← / ↑</strong> pick first · <strong>D / → / ↓</strong> pick second · <strong>S</strong> skip · <strong>L</strong> stacked/split</span>
</footer>

<div id="boardModal" onclick="if(event.target===this) closeBoard()">
  <div class="modal-card">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
      <h2>Round {round_num} Standings (Elo)</h2>
      <button onclick="closeBoard()">Close</button>
    </div>
    <table>
      <thead><tr><th>#</th><th>Variant</th><th>Elo</th><th>W-L</th><th>Preview</th></tr></thead>
      <tbody id="boardBody"></tbody>
    </table>
    <div style="display:flex;gap:8px;margin-bottom:10px;">
      <button class="primary" onclick="downloadWinners()">Download round_{round_num}_winners.json</button>
      <button onclick="copyWinners()">Copy JSON</button>
      <button onclick="resetVotes()">Reset Votes</button>
    </div>
    <pre id="exportJson"></pre>
  </div>
</div>

<script>
const VARIANTS = {variants_json};
const STORE_KEY = "navidrome_ui_tourney_{screen}_r{round_num}_v2";

let state = JSON.parse(localStorage.getItem(STORE_KEY) || "null") || {{
  ratings: Object.fromEntries(VARIANTS.map(v => [v.id, 1500])),
  wins: Object.fromEntries(VARIANTS.map(v => [v.id, 0])),
  losses: Object.fromEntries(VARIANTS.map(v => [v.id, 0])),
  matches: [],
  notes: []
}};

let currentPair = [VARIANTS[0], VARIANTS[1]];

function save() {{ localStorage.setItem(STORE_KEY, JSON.stringify(state)); }}

function syncLayoutLabels() {{
  const stacked = document.getElementById("arenaMain").classList.contains("is-stacked");
  document.getElementById("layoutBtn").textContent = stacked ? "Switch to Side-by-Side (L)" : "Switch to Full-Width Stacked (L)";
  document.getElementById("pickLeftBtn").textContent = stacked ? "Pick Top (↑ / A)" : "Pick Left (← / A)";
  document.getElementById("pickRightBtn").textContent = stacked ? "Pick Bottom (↓ / D)" : "Pick Right (→ / D)";
}}

function toggleLayout() {{
  document.getElementById("arenaMain").classList.toggle("is-stacked");
  syncLayoutLabels();
}}

function nextPair() {{
  if (VARIANTS.length < 2) return;
  const counts = Object.fromEntries(VARIANTS.map(v => [v.id, (state.wins[v.id]||0) + (state.losses[v.id]||0)]));
  const sorted = [...VARIANTS].sort((a, b) => counts[a.id] - counts[b.id] || Math.random() - 0.5);
  const a = sorted[0];
  const rest = sorted.slice(1).sort((x, y) =>
    Math.abs((state.ratings[x.id]||1500) - (state.ratings[a.id]||1500)) -
    Math.abs((state.ratings[y.id]||1500) - (state.ratings[a.id]||1500)) + (Math.random() - 0.5) * 40
  );
  const b = rest[0];
  currentPair = Math.random() < 0.5 ? [a, b] : [b, a];
  renderPair();
}}

function renderPair() {{
  const [L, R] = currentPair;
  document.getElementById("leftName").textContent = L.name;
  document.getElementById("leftDir").textContent = L.direction;
  document.getElementById("leftFrame").src = L.file;
  document.getElementById("rightName").textContent = R.name;
  document.getElementById("rightDir").textContent = R.direction;
  document.getElementById("rightFrame").src = R.file;
  document.getElementById("status").textContent =
    `${{VARIANTS.length}} variants · ${{state.matches.length}} picks made`;
}}

function pick(side) {{
  const [L, R] = currentPair;
  const winner = side === "left" ? L : R;
  const loser = side === "left" ? R : L;
  const rw = state.ratings[winner.id] || 1500;
  const rl = state.ratings[loser.id] || 1500;
  const ew = 1 / (1 + Math.pow(10, (rl - rw) / 400));
  const k = 32;
  state.ratings[winner.id] = Math.round(rw + k * (1 - ew));
  state.ratings[loser.id] = Math.round(rl + k * (0 - (1 - ew)));
  state.wins[winner.id] = (state.wins[winner.id] || 0) + 1;
  state.losses[loser.id] = (state.losses[loser.id] || 0) + 1;
  const noteEl = document.getElementById("note");
  const note = noteEl.value.trim();
  if (note) {{
    state.notes.push({{ winner: winner.id, loser: loser.id, note }});
    noteEl.value = "";
  }}
  state.matches.push({{ winner: winner.id, loser: loser.id }});
  save();
  nextPair();
}}

function skipPair() {{ nextPair(); }}
function openTab(side) {{
  const v = side === "left" ? currentPair[0] : currentPair[1];
  window.open(v.file, "_blank");
}}

function buildExport() {{
  const ranked = [...VARIANTS]
    .map(v => ({{
      id: v.id, name: v.name, file: v.file, direction: v.direction,
      elo: state.ratings[v.id] || 1500,
      wins: state.wins[v.id] || 0,
      losses: state.losses[v.id] || 0
    }}))
    .sort((a, b) => b.elo - a.elo);
  return {{
    screen: "{screen}",
    round: {round_num},
    total_picks: state.matches.length,
    top_winners: ranked.slice(0, 4),
    all_ranked: ranked,
    notes: state.notes
  }};
}}

function openBoard() {{
  const exp = buildExport();
  const tbody = document.getElementById("boardBody");
  tbody.innerHTML = exp.all_ranked.map((r, i) => `
    <tr>
      <td>${{i+1}}</td>
      <td><strong>${{r.name}}</strong><br><small style="color:#94a0b8">${{r.direction}}</small></td>
      <td>${{r.elo}}</td>
      <td>${{r.wins}}-${{r.losses}}</td>
      <td><a href="${{r.file}}" target="_blank" style="color:#7c9cff">Open</a></td>
    </tr>`).join("");
  document.getElementById("exportJson").textContent = JSON.stringify(exp, null, 2);
  document.getElementById("boardModal").classList.add("open");
}}
function closeBoard() {{ document.getElementById("boardModal").classList.remove("open"); }}
function copyWinners() {{ navigator.clipboard.writeText(JSON.stringify(buildExport(), null, 2)); }}
function downloadWinners() {{
  const blob = new Blob([JSON.stringify(buildExport(), null, 2)], {{ type: "application/json" }});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "round_{round_num}_winners.json";
  a.click();
}}
function resetVotes() {{
  localStorage.removeItem(STORE_KEY);
  location.reload();
}}

window.addEventListener("keydown", (e) => {{
  if (document.activeElement && document.activeElement.id === "note") return;
  if (e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key.toLowerCase() === "a") pick("left");
  else if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key.toLowerCase() === "d") pick("right");
  else if (e.key.toLowerCase() === "s") skipPair();
  else if (e.key.toLowerCase() === "l") toggleLayout();
}});

syncLayoutLabels();
nextPair();
</script>
</body>
</html>
"""


def lint_studio_noir(html: str) -> list[str]:
    """Verify a Studio Noir prototype obeys tir's matte-charcoal anti-slop rules."""
    low = html.lower()
    issues: list[str] = []
    if "#19191b" not in low:
        issues.append("missing matte charcoal ground #19191b")
    for banned in ("linear-gradient", "radial-gradient", "conic-gradient", "lineargradient", "radialgradient"):
        if banned in low:
            issues.append(f"contains forbidden gradient ({banned})")
    if re.search(r"blur\(\s*(?:[3-9]\d|\d{3,})px", low):
        issues.append("contains heavy ambient blur glow")
    return issues


def run_generate(args: argparse.Namespace) -> int:
    screen = args.screen
    out_root = Path(args.out_dir) / screen / f"round_{args.round}"
    out_root.mkdir(parents=True, exist_ok=True)
    tracks = sample_library_tracks(Path(args.cache_dir))

    brief = SCREEN_BRIEFS[screen]
    dir_map = {
        "studio-noir-stage": STUDIO_NOIR_DIRECTIONS,
        "studio-noir-dj": STUDIO_NOIR_DJ_DIRECTIONS,
        "studio-noir-app": STUDIO_NOIR_APP_DIRECTIONS,
        "studio-noir-picks": STUDIO_NOIR_PICKS_DIRECTIONS,
    }
    pool_dirs = dir_map.get(brief.get("directions", ""), DESIGN_DIRECTIONS)
    directions = pool_dirs[: args.count]
    if args.dry_run:
        print(f"[dry-run] Screen={screen} Round={args.round} Variants={len(directions)} -> {out_root}")
        for idx, (dname, _) in enumerate(directions, 1):
            print(f"  v{idx:02d}: {dname}")
        return 0

    client = FeatherlessClient.from_env(Path(args.key_file) if args.key_file else None)
    variants: list[dict[str, Any]] = []

    def _gen(idx: int, dname: str, dnotes: str) -> tuple[dict[str, Any] | None, str | None]:
        vid = f"r{args.round}_v{idx:02d}"
        fname = f"{vid}.html"
        fpath = out_root / fname
        if fpath.exists() and not args.force:
            return {"id": vid, "name": f"Variant {idx:02d}", "direction": dname, "file": fname}, None
        is_noir = str(brief.get("directions", "")).startswith("studio-noir")
        prompt = build_round1_prompt(screen, dname, dnotes, tracks)
        last_err: Exception | None = None
        for attempt in range(3):
            try:
                raw = client.chat_text(args.model, HTML_SYSTEM, prompt, temperature=0.72, max_tokens=9000)
                html = extract_html(raw)
                if is_noir:
                    issues = lint_studio_noir(html)
                    if issues and attempt < 2:
                        prompt = (
                            build_round1_prompt(screen, dname, dnotes, tracks)
                            + "\n\nCRITICAL FIX REQUIRED — your previous draft failed Studio Noir lint: "
                            + "; ".join(issues)
                            + ". Use ONLY solid flat colors (#19191b ground, #212124 quiet surface, #eaeaed/#c3c3c9/#9b9ba4 inks, #98a2eb accent), ZERO CSS or SVG gradients, and ZERO blur glows."
                        )
                        continue
                fpath.write_text(html, encoding="utf-8")
                return {"id": vid, "name": f"Variant {idx:02d}", "direction": dname, "file": fname}, None
            except Exception as e:
                last_err = e
        return None, f"{vid} ({dname}): {last_err}"

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futs = [pool.submit(_gen, i, dn, nt) for i, (dn, nt) in enumerate(directions, 1)]
        for fut in concurrent.futures.as_completed(futs):
            v, err = fut.result()
            if err:
                print(f"[ERR] {err}", file=sys.stderr, flush=True)
            elif v:
                variants.append(v)
                print(f"[OK] {v['id']} — {v['direction']}", flush=True)

    variants.sort(key=lambda x: x["id"])
    (out_root / "manifest.json").write_text(json.dumps(variants, indent=2), encoding="utf-8")
    arena_path = out_root / "arena.html"
    arena_path.write_text(render_arena_html(screen, args.round, variants), encoding="utf-8")
    print(f"Built {len(variants)} variants + arena -> {arena_path}")
    return 0 if variants else 1


def run_evolve(args: argparse.Namespace) -> int:
    winners_path = Path(args.winners)
    wdata = json.loads(winners_path.read_text(encoding="utf-8"))
    screen = wdata["screen"]
    prev_round = int(wdata["round"])
    next_round = prev_round + 1
    prev_dir = Path(args.out_dir) / screen / f"round_{prev_round}"
    next_dir = Path(args.out_dir) / screen / f"round_{next_round}"
    next_dir.mkdir(parents=True, exist_ok=True)

    top = wdata.get("top_winners") or []
    parents: list[dict[str, Any]] = []
    for t in top[:4]:
        fp = prev_dir / t["file"]
        if fp.exists():
            parents.append({**t, "html": fp.read_text(encoding="utf-8")})
    if not parents:
        print(f"No parent HTML files found in {prev_dir}", file=sys.stderr)
        return 1

    notes_text = "; ".join(n.get("note", "") for n in wdata.get("notes", []) if n.get("note"))
    recipes = [
        ("Crossover 1×2 (Cleaner Hierarchy)", [parents[0], parents[min(1, len(parents) - 1)]], "Combine Parent 1's layout with Parent 2's typography and visual polish."),
        ("Crossover 1×3 (Tighter Density)", [parents[0], parents[min(2, len(parents) - 1)]], "Blend Parent 1's focal structure with Parent 3's compact telemetry clarity."),
        ("Mutation: Maximum Restraint", [parents[0]], "Strip away 30% of visual chrome from Parent 1 while making primary cues sharper."),
        ("Mutation: Richer Micro-Interactions", [parents[0]], "Keep Parent 1's layout, elevate interactive feedback, transitions, and states."),
        ("Mutation: Alternative Accent & Contrast", [parents[min(1, len(parents) - 1)]], "Keep Parent 2's structure, push contrast and typography balance to studio grade."),
        ("Wildcard Synthesis", parents[:3], "Synthesize the strongest single idea from each parent into one cohesive flagship design."),
    ][: args.count]

    client = FeatherlessClient.from_env(Path(args.key_file) if args.key_file else None)
    variants: list[dict[str, Any]] = []

    def _evo(idx: int, label: str, ps: list[dict[str, Any]], goal: str) -> tuple[dict[str, Any] | None, str | None]:
        vid = f"r{next_round}_v{idx:02d}"
        fname = f"{vid}.html"
        try:
            prompt = build_evolve_prompt(screen, label, ps, notes_text, goal)
            raw = client.chat_text(args.model, HTML_SYSTEM, prompt, temperature=0.7, max_tokens=9000)
            (next_dir / fname).write_text(extract_html(raw), encoding="utf-8")
            return {"id": vid, "name": f"Gen {next_round} · #{idx:02d}", "direction": label, "file": fname}, None
        except Exception as e:
            return None, f"{vid}: {e}"

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futs = [pool.submit(_evo, i, lb, ps, gl) for i, (lb, ps, gl) in enumerate(recipes, 1)]
        for fut in concurrent.futures.as_completed(futs):
            v, err = fut.result()
            if err:
                print(f"[ERR] {err}", file=sys.stderr, flush=True)
            elif v:
                variants.append(v)
                print(f"[OK] {v['id']} — {v['direction']}", flush=True)

    variants.sort(key=lambda x: x["id"])
    (next_dir / "manifest.json").write_text(json.dumps(variants, indent=2), encoding="utf-8")
    arena_path = next_dir / "arena.html"
    arena_path.write_text(render_arena_html(screen, next_round, variants), encoding="utf-8")
    print(f"Evolved {len(variants)} Gen-{next_round} variants + arena -> {arena_path}")
    return 0 if variants else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Navidrome UI Design Tournament via Featherless")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_gen = sub.add_parser("generate", help="Generate Round 1 variants and interactive arena")
    p_gen.add_argument("--screen", choices=sorted(SCREEN_BRIEFS.keys()), default="dj-hud")
    p_gen.add_argument("--count", type=int, default=8, help="Number of visual directions (up to 12)")
    p_gen.add_argument("--round", type=int, default=1)
    p_gen.add_argument("--model", default=DEFAULT_UI_MODEL)
    p_gen.add_argument("--workers", type=int, default=2)
    p_gen.add_argument("--cache-dir", default=str(DEFAULT_CACHE_DIR))
    p_gen.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR))
    p_gen.add_argument("--key-file", default="")
    p_gen.add_argument("--force", action="store_true")
    p_gen.add_argument("--dry-run", action="store_true")

    p_all = sub.add_parser("generate-all", help="Generate Round 1 arenas for all 3 screens (dj-hud, stage, picks)")
    p_all.add_argument("--count", type=int, default=8, help="Number of visual directions per screen (up to 12)")
    p_all.add_argument("--round", type=int, default=1)
    p_all.add_argument("--model", default=DEFAULT_UI_MODEL)
    p_all.add_argument("--workers", type=int, default=2)
    p_all.add_argument("--cache-dir", default=str(DEFAULT_CACHE_DIR))
    p_all.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR))
    p_all.add_argument("--key-file", default="")
    p_all.add_argument("--force", action="store_true")
    p_all.add_argument("--dry-run", action="store_true")

    p_evo = sub.add_parser("evolve", help="Breed next generation from exported round_N_winners.json")
    p_evo.add_argument("--winners", required=True, help="Path to round_N_winners.json")
    p_evo.add_argument("--count", type=int, default=6)
    p_evo.add_argument("--model", default=DEFAULT_UI_MODEL)
    p_evo.add_argument("--workers", type=int, default=2)
    p_evo.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR))
    p_evo.add_argument("--key-file", default="")

    args = parser.parse_args(argv)
    if args.cmd == "generate":
        return run_generate(args)
    if args.cmd == "generate-all":
        rc = 0
        for scr in ("dj-hud", "stage", "picks"):
            print(f"\n=== Generating Round {args.round} for {scr} ===", flush=True)
            sub_args = argparse.Namespace(**vars(args), screen=scr)
            r = run_generate(sub_args)
            if r != 0:
                rc = r
        return rc
    if args.cmd == "evolve":
        return run_evolve(args)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
