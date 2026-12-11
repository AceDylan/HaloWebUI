"""提示词增强 for the video studio (/workspace/videos) and the image studio (/workspace/images).

Before a request is made, gpt-chat (the user's own, else the strongest text model) reads it:

1. **分析需求** — does making it well need facts looked up on the web, and (video only) does its
   content first need working out: a 精答 answer (an explanation, an analysis, a how-to that has
   to be right) or a 讨论 (a contested question the video should present from several sides)?
2. **联网搜索** — the discussion room's evidence pack (the app's own web search, with a second
   look), when the request needs facts and the user leaves 联网搜索 on;
   **精答 / 讨论** — or the question goes to 精答 / 讨论台 as one started there (a chat of its
   own the user can open), and its answer / conclusion is the material once it is written;
3. **增强** — gpt-chat rewrites the request on that material: complete, sized to the settings,
   facts only from the material, with the key facts as notes and the sources it used.

The studio then carries on as before (the video brief goes to Hermes, the image is generated)
with the enhanced text. A job lives in memory for an hour; the 精答 / 讨论 it started stays.

With a 辅助决策模型 (utils/decision_model.py) set, the video's two choices of 分析需求 — the web
or not, 精答 / 讨论 first or not — are its; gpt-chat still writes the texts (the question, what
to search) and decides as before when the decision fails.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Optional

log = logging.getLogger(__name__)

KINDS = ("video", "image")
IDEA_MAX_CHARS = 6000
SETTINGS_MAX_CHARS = 1500
# what the enhanced request and its notes may take (the video brief travels to the chat whole,
# at most 8000 characters with its fixed parts)
ENHANCED_MAX_CHARS = {"video": 3600, "image": 1500}
NOTES_MAX_CHARS = 1200
# a revision the user asks for: the script in the box and what to change
DRAFT_MAX_CHARS = 6000
FEEDBACK_MAX_CHARS = 2000
SOURCES_MAX = 6
SOURCE_EXCERPT_CHARS = 1400
MATERIAL_MAX_CHARS = 9000

PLAN_TIMEOUT_SECONDS = 60
SEARCH_TIMEOUT_SECONDS = 150
ENHANCE_TIMEOUT_SECONDS = 120
DEEPER_TIMEOUT_SECONDS = {"answer": 15 * 60, "discuss": 30 * 60}
DEEPER_POLL_SECONDS = 4

MAX_RUNNING_PER_USER = 2
JOB_TTL_SECONDS = 3600

DEEPER = {"answer": {"label": "精答", "page": "/answer/"}, "discuss": {"label": "讨论", "page": "/discuss/"}}
STEP_LABELS = {
    "plan": "分析需求",
    "search": "联网搜索",
    "answer": "精答",
    "discuss": "讨论",
    "enhance": "增强提示词",
    "review": "复核",
    "revise": "按复核意见修改",
    "feedback": "按你的意见修改",
}

WHAT = {
    "video": (
        "HaloWebUI's video studio: an AI animation director & maker produces high-concept animated films "
        "by one of two routes — illustrated (consistent gpt-image keyframes in one style with 2.5D camera "
        "moves in Remotion) or graphic (Remotion shapes, icons, charts and typography) — plus split-screen "
        "animation + home-PC JIZURA kinetic lyrics, animated visual explainers, or edited user footage; "
        "narration by TTS, burned-in subtitles. Taste through restraint: one focus per frame. Never pure "
        "text-only kinetic videos, simplistic single-still slides, code-drawn cartoon people, or bland mundane diary plots."
    ),
    "image": "HaloWebUI's image studio: one picture from a text-to-image model (gpt-image class), optionally edited from reference images.",
}


def clean(value: Any, limit: int) -> str:
    text = str(value or "").replace("\r\n", "\n").replace("\x00", "")
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return text[:limit].rstrip()


def _bool(value: Any) -> bool:
    return value is True or str(value).strip().lower() in {"true", "1", "yes"}


# --- 1. 分析需求 --------------------------------------------------------------------------------


def plan_messages(kind: str, idea: str, settings: str, *, research: bool, deeper: bool, texts: bool = False) -> list[dict]:
    """``texts``: a 辅助决策模型 makes the choices, so the question is written whatever this plan picks."""
    asks = []
    if research:
        asks.append(
            '"research": true when making it well needs facts that are current, specific or checkable on the web '
            "(news, data, statistics, product specs, prices, recent events, a real person's / place's / brand's / "
            "artwork's actual details, technical accuracy). false for fiction, moods, abstract or everyday scenes, "
            "a request whose own text (or attachments) already gives the content, or anything the maker can write from common knowledge."
        )
    if deeper:
        asks.append(
            '"deeper": "answer" when the video\'s content itself must first be worked out correctly by an expert answer '
            "(an explanation, analysis, tutorial, plan, or a question with a right answer the video then presents); "
            '"discuss" when it is contested, opinion-based or a prediction and the video should present several '
            "perspectives or a balanced conclusion (pros and cons, debates, choosing between options); "
            '"none" when the user already wrote the content, or it is a story, mood piece, montage, music video or an edit '
            "of their footage, or simple enough for the maker to write directly. Prefer none: pick answer / discuss only "
            "when the video would be wrong or shallow without it. "
            + ('Always write "question"' if texts else 'With answer / discuss, "question" is')
            + " the self-contained question (in the user's language) whose answer is the content the video presents."
        )
    keys = ['"research": bool' if research else None, '"deeper": "none" | "answer" | "discuss"' if deeper else None]
    keys += ['"question": ""' if deeper else None, '"search": "what to look up, one line"' if research else None]
    shape = ", ".join(k for k in keys + ['"reason": "一句中文"'] if k)
    system = (
        f"You prepare a request for {WHAT[kind]} Before it is enhanced and made, decide:\n- "
        + "\n- ".join(asks)
        + f"\nReply with one JSON object only: {{{shape}}}"
    )
    user = f"用户的需求：\n{idea}" + (f"\n\n已定的设置：\n{settings}" if settings else "")
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


def normalize_plan(raw: Any, *, research: bool, deeper: bool, texts: bool = False) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    mode = str(raw.get("deeper") or "none").strip().lower() if deeper else "none"
    question = clean(raw.get("question"), 1500)
    if mode not in DEEPER or not question:
        mode = "none"
    return {
        "research": research and _bool(raw.get("research")),
        "deeper": mode,
        "question": question if mode != "none" or (texts and deeper) else "",
        "search": clean(raw.get("search"), 300),
        "reason": clean(raw.get("reason"), 200),
    }


# 辅助决策 (utils/decision_model.py): the plan's two choices as typed questions. Going to 精答 / 讨论
# takes minutes, so those options say so (a judge otherwise picks them for everything).
DECISION_DEEPER = {
    "none": "The maker writes the content directly: the user already wrote it, or it is a story, mood piece, montage, "
    "music video or an edit of their footage, or simple enough to write from common knowledge. The default when unsure.",
    "answer": "Slow (minutes): an expert answer first works out content that has to be right (an explanation, analysis, "
    "tutorial or plan the video presents). Only when the video would be wrong or shallow without it.",
    "discuss": "Slowest (up to half an hour): several models first discuss a contested, opinion-based or predictive topic "
    "the video should present from several sides or with a balanced conclusion. Only then.",
}


def decision_request(kind: str, idea: str, settings: str, *, research: bool, deeper: bool) -> tuple[dict, dict]:
    """(state, questions) for the decision model: only the choices the user left open."""
    from open_webui.utils import decision_model as dm

    questions: dict = {}
    if research:
        questions["research"] = dm.noul(
            "`request` is a user's request to `studio`, with the `settings` already decided. Does making it well need "
            "facts that are current, specific or checkable on the web (news, data, statistics, product specs, prices, "
            "recent events, a real person's / place's / brand's actual details, technical accuracy)? No for fiction, "
            "moods, abstract or everyday scenes, a request whose own text already gives the content, or anything the "
            "maker can write from common knowledge."
        )
    if deeper:
        questions["deeper"] = dm.choice(
            "`request` is a user's request to `studio`, with the `settings` already decided. Before it is enhanced and "
            "made, should its content first be worked out elsewhere?",
            DECISION_DEEPER,
        )
    return {"studio": WHAT[kind], "request": idea, "settings": settings}, questions


def decided_plan(plan: dict, answers: dict, idea: str) -> dict:
    """The plan with the decision's choices; the question falls back to the request itself."""
    out = dict(plan)
    if "research" in answers:
        out["research"] = answers["research"]["noul"] >= 0.5
    if "deeper" in answers:
        out["deeper"] = answers["deeper"]["choice"]
    out["question"] = (out["question"] or clean(idea, 1500)) if out["deeper"] != "none" else ""
    return out


def _said(plan: dict) -> str:
    if plan["deeper"] != "none":
        return f"先交给{DEEPER[plan['deeper']]['label']}"
    return "需要联网查资料" if plan["research"] else ""


# --- 3. 增强 ------------------------------------------------------------------------------------


def _material_text(sources: list[dict], conclusion: str) -> str:
    parts = []
    if conclusion:
        parts.append("结论（已写好的精答回答 / 讨论结论，内容以它为准）：\n" + conclusion)
    for source in sources:
        parts.append(f"[{source['n']}] {source.get('title') or source['url']}\n{source['url']}\n{source.get('excerpt') or ''}")
    return clean("\n\n".join(parts), MATERIAL_MAX_CHARS)


def _calm_rhythm(settings: str) -> bool:
    """Read only the explicit pace setting in videoSettingsText, not the idea or draft."""
    return any(line.startswith("- 节奏密度：舒缓（已指定）") for line in settings.splitlines())


def _video_task(limit: int, calm: bool = False) -> str:
    """How a video treatment is written: the writer's instructions, and what the review checks."""
    intro = (
        "Write a calm, visually specific director's treatment. Give shots time to develop, "
        "with gentle continuous movement, voice and intentional silence suited to the request. "
    ) if calm else (
        "Act as an award-winning short-video animation director and viral visual screenwriter (the storytelling craft of "
        "the best animated shorts combined with top Douyin & Xiaohongshu high-completion viral pacing). "
        "Rewrite the user's video request into a fast-paced, vivid, restrained and production-ready director's treatment "
        "for the agent that will make the video. "
    )
    intent = (
        "Pace is the user's explicit choice for every frame ratio. Start on a clear image and let "
        "movement, sound and unhurried transitions follow the subject. Give believable time spans "
        "within the selected runtime, not a fixed shot count. When there is no narration, tell the "
        "story with image and sound. End with a natural resolution. "
    ) if calm else (
        "Settings marked 自动 (做法, 节奏密度, 开场钩子, 动画编排, PC JIZURA) are YOURS to decide from the content — the user deliberately left them to you: "
        "pick one for each, put the picks in ONE short line at the very top of the treatment (e.g. 做法：剧情动画 · 节奏：快节奏 · 钩子：反差反转 · 编排：视觉隐喻), and follow them throughout; anything the user's own words ask for wins over your pick.\n"
        "ANTI-CLICHÉ, ONE VISUAL METAPHOR & FULL NARRATION (mandatory — never slow or watered-down): "
        "Never settle for bland, literal, mundane everyday plots (e.g. stretching one trivial errand like 'sent a message, got no reply, walked down a hallway, opened a door' across a whole film) or slow sparse monologues. "
        "For abstract, emotional, psychological, reflective, or conceptual topics (such as overthinking/worry, self-discipline, anxiety, principles), invent ONE bold CORE VISUAL METAPHOR and a RECURRING VISUAL MOTIF that ONLY animation can pull off, carried through the whole film (never several metaphors stacked) — e.g., exaggerated scale contrast (a tiny pebble casting a 100-meter shadow monster under an overthinking spotlight, collapsing into a palm-sized paper creature the moment real sunlight hits), surreal mental-space morphing, anthropomorphic contraptions, or 3–5 sharply relatable modern-life micro-vignettes fused seamlessly by one visual motif. "
        "WRITE THE NARRATION FULL TO MATCH RUNTIME (zero dead air): unless the pace is 舒缓 (only for clearly lyrical, healing or bedtime topics), target dense spoken storytelling (~3.8–4.8 Chinese chars/s: ~115–145 chars for 30 s, ~170–215 chars for 45 s, ~230–280 chars for 60 s, ~560–720 chars for 150–180 s / full-song length) with crisp colloquial punchy sentences (<= 14 chars per line), concrete relatable examples, sharp contrasts, and zero wasted filler. "
        "NEVER leave 3–10 s silent music intros or long empty stretches, and NEVER stretch 10–15 short sparse lines across a 2–3 minute song! When the pace is 舒缓, allow 1.5–2.5 s poetic music breathing beats; in 快节奏 (default), keep spoken lines tightly chained with <= 0.4 s pauses.\n"
        "VIRAL SHORT-VIDEO RETENTION ARC & FAST VARIABLE PACING (never slow or monotonous equal-length rows): "
        "Engineer maximum completion rate: "
        "(a) GOLDEN 0–3 s ZERO-WAIT DUAL HOOK: within 0.3–0.8 s hit simultaneously with an eye-popping animated action/contrast AND the first spoken hook (curiosity gap, counter-intuitive reversal, loss aversion, or sharp pain point — NEVER open with silent waiting, black screens, or '大家好'); "
        "(b) FAST CUTS & TWIST CADENCE: change shot size or cut every 1.5–3 s (on illustrated keyframes: a push-in, detail crop or close-up variant of the same picture; never hold one framing > 3 s in 快节奏), and land a mini-twist, new relatable scenario, or emotional escalation every 10–15 s; "
        "(c) MID-VIDEO RETENTION HOOK (~35–45%): drop a sharp anti-scroll twist or question ('但最扎心的还不是这个…') right where viewer attention dips; "
        "(d) 60–75% HERO CLIMAX REVERSAL: unleash the peak visual metaphor transformation on the musical climax; "
        "(e) SNAPPY LOOPABLE PAYOFF & INTERACTION CTA (final 2–3 s): resolve cleanly by echoing and transforming the opening motif (inviting replay) with one natural comment/save cue, held ~1 s with ongoing ambient motion (zero slow dragging outro). "
        "NEVER cut a medium/long video into 20+ identical 6-second metronome rows: "
        "for short videos (<= 45 s), design 8–14 tightly paced shots (varying 1.5–3.5 s); "
        "for medium/long videos (60–180 s or full-song length), structure into 7–10 dense dramatic Acts/Chapters (幕), each stating its time span, rapid 1.5–3 s internal beat/shot-size cuts, full high-density narration lines (not sparse placeholders), hero visual transformation, and creative transition.\n"
    )
    settings_rules = (
        "Keep everything the user asked for (topic, audience, tone, style, must-have details, wording they insist on). "
        "The settings listed are decided and stated separately in the brief (画幅, 时长, 配音, 字幕, 背景音乐, 附件): "
        "never contradict them and do not repeat them as bare setting items, but tailor narrative density and pacing strictly to the length and pace. "
        "The art direction (画风) is NOT yours to fix: the maker picks it from your final script (the settings say 画风：自动). "
        "Write every shot by what we see and feel — subject, action, emotion, shot size, light and colour temperature — so a fitting direction can render it; "
        "never name a rendering style or preset of your own (日漫, 水墨, 赛博, HUD …), but keep, word for word, any visual style the user's own words ask for. "
    )
    art_rules = (
        "ART DIRECTION BY ROUTE — ONE FOCUS, SPACE, 60/30/10, SHOT-SIZE CONTRAST & CREATIVE TRANSITIONS: "
        "In every shot/act specify: (a) ONE subject per frame — everything else steps back (smaller, darker, softer); leave breathing room (about 25–35% of the frame) and keep the subject off the edges; one colour mood per act that a 60/30/10 palette (background / subject / accent) can carry, the accent only on the current focus; an explicit user wish overrides these; never add arrows, badges, highlight rings, comic sound words or full-screen particles to fill space; "
        "(b) the shot written for its route, chosen per scene by its content (people, feelings and stories → illustrated; mechanisms, numbers and steps → graphic; label it per shot): illustrated → a picture description ready for image generation (subject, setting, light, composition with room for subtitles), split into layers when a character moves (the character as a cut-out, the setting as an empty background plate), plus the camera move and the small life inside the shot (parallax between layers, breathing, hair or cloth sway, rain, steam or light flicker, an expression or pose change of the same character) — never a slideshow of zooms and pans; graphic → the shapes, icons, chart or type layout and how they animate (eased spring motion); never ask for code-drawn people or characters, never mix a generated picture and vector drawings in one shot; "
        "(c) shot size and explicit creative transitions that fit this pace (match cut, graphic morph, foreground wipe, light wash — never vague '镜头切换'); pace comes from the script, cuts and shot-size contrast, not from piling up effects.\n"
        "SETTINGS, ROUTE, STYLE & JIZURA DISCIPLINE: "
        "Visual priority: explicit user visual requirements > reference attachments > the maker's later choice of art direction. "
        "Honor 节奏密度 and 动画编排 when supplied; one route per shot (illustrated: people, animals and complex objects only from generated pictures; graphic: no humanoid figures, people as iconic symbols, a shot that truly needs a concrete person becomes a generated picture); never design pure kinetic text on plain dark backgrounds or static title cards. "
        "When 烧录中文字幕 is enabled in settings, DO NOT ask for flashy on-screen text animations or giant floating highlight words — keep on-screen text minimal and give the screen to one clear animated subject per shot. "
        "PC JIZURA is off by default: use it only when you pick 分屏混搭 (strong-beat short videos) or the user asks; accents stay short (hook, chapter, climax) and in the film's palette. For 分屏混搭, both halves share one 60/30/10 palette and title-face character, the seam is an even gap or a still thin line (no beat-flashing divider), and only one half leads at a time — specify the concrete moments where the animated half and the JIZURA half hand the focus to each other. "
        "Respect the chosen 做法: 素材精剪 (only when the user uploaded video to cut in) keeps its original subject; storybook animations use layered motion over unified illustrations. If a required rendering capability is unavailable, state the limitation instead of silently promising it. "
        "When updating a previously enhanced draft, retain content and user edits but reconcile obsolete generated visual details and timing with current settings. Reference attachments are not automatically footage to insert; if only names are provided, leave visual extraction to the maker. The look never changes 做法, frame, duration, voice, subtitle switch, or music. "
    )
    ending = (
        "Include a quiet opening, a paced storyboard, a resolution and a cover concept. "
        "Use concise plain-text headings. "
    ) if calm else (
        "Only when the settings list 抖音爆款优化: optimize relentlessly for high completion, saves, and replays — hook visually + verbally within 0–3 s using the strongest animated hook pattern for the topic (反差反转, 情景代入, 高能前置 or 视觉清单) (never open with '大家好', silent intro, or a bare text card), tighten pacing to 1.5–3 s animated visual cuts (2-4 seconds max on calm beats) with dense crisp colloquial lines (<= 14 Chinese chars per sentence, brisk TTS pace), plant a mid-video retention hook, for a 9:16 frame respect the 9:16 Douyin UI safe zone (keep focal characters and subtitles clear of right-side buttons and bottom bar), restrain on-screen text effects whenever subtitles are enabled, close with a snappy loopable animated payoff + natural comment/save cue, and include a clean 6–10 character high-CTR animated cover title and high-contrast cover framing.\n"
        "OUTPUT FORMAT & LENGTH BUDGET: "
        "Organize cleanly with concise plain-text headings: 【核心创意与视觉母题】, 【画面基调与制作路线】 (the emotional arc in light and colour temperature per act, the route per scene — no rendering style named unless the user's own words ask for one, then kept word for word), 【快切分镜与转场编排】, 【高潮名场面与互动收尾】, 【动画封面建议】. "
    )
    return (
        f"{intro}{settings_rules}{intent}{art_rules}{ending}"
        f"Keep the complete response comfortably under {limit - 200} characters, with the ending and cover intact."
    )


# a revision: the previous draft and what to change in it (the review's issues, or the user's)
# 生图's 色卡: the writer's own call for each picture, so this says how to decide, never which colours
# or roles to use (examples here would come back in every card). The studio shows the #RRGGBB it finds.
IMAGE_COLOUR_CARD = (
    "Colour card (色卡): you are this picture's colour director as well. Judge from the picture itself — subject, place, hour, "
    "light, mood, medium — whether a card would make it look better, and if so what belongs in it. There is no standard set: what "
    "each colour is for, the exact values and their shares all follow from this picture, and unlike pictures get unlike cards. Nor "
    "is there a usual number: count the colours this picture truly rests on — two or three for a spare or near-monochrome one, "
    "eight or more for a crowded, festive one — rather than settling on a habitual five. Write it as a section of its own headed 色卡 before any closing constraints (in a structured template: inside its "
    "colour part), one colour per line: a role named for what it does in this picture, its #RRGGBB, where it falls, its rough share. "
    "Only roles the picture really has; unequal shares, with a clear dominant and little of the strongest accent. Close the section "
    "with one line saying the values only guide the colouring and no swatches or colour codes may be drawn. The rest of the prompt "
    "must agree with the card and not list the colours again.\n"
    "The user's own colours come first: a card or colours they gave stay exactly as given, never replaced or joined by a second "
    "card, and a brand, logo or real thing keeps its true colours. Leave the card out when it would hurt: black-and-white, ink or "
    "line-only work, a cut-out, or an edit of a reference image that should keep its colours. For a realistic photograph make it a "
    "loose grading guide rather than flat colours."
)

REVISE_FROM = {
    "review": "复核意见（逐条落实；与用户原话冲突时以用户原话为准）",
    "user": "用户的修改意见（用户最终拍板：逐条照做，优先于你的其他偏好；只有违背已定设置时才在开头一句说明并按设置做；画风不是已定设置，意见里的画风要求照写）",
}


def enhance_messages(kind: str, idea: str, settings: str, *, sources: list[dict], conclusion: str,
                     draft: str = "", feedback: str = "", feedback_from: str = "review") -> list[dict]:
    limit = ENHANCED_MAX_CHARS[kind]
    if kind == "video":
        task = _video_task(limit, _calm_rhythm(settings))
    else:
        task = (
            "Rewrite the user's prompt for a text-to-image model. Keep the subject and every requirement; add the composition, "
            "camera angle and framing, lighting, color palette, medium / style, key details and mood; put any text that must appear "
            "in the picture in quotes, exactly. With reference images, keep the instructions about them. When the prompt is a "
            "structured template (sections, fields), keep its structure and refine only its content.\n"
            f"{IMAGE_COLOUR_CARD}"
        )
    rules = (
        f"{task}\nWhen material (web findings or a 精答 / 讨论 conclusion) is given: use facts only from it, put the key facts, "
        "names and numbers where they belong, never invent figures; when it contradicts the user's assumption, follow the "
        "material and say so in notes. Write in the user's language (Chinese by default). Plain text with short headings or "
        f"lists, no code blocks, no Markdown tables, never the text \"MEDIA:\", at most {limit} characters.\n"
        'Reply with one JSON object only: {"idea": "the enhanced request", '
        f'"notes": "with material: the key facts it rests on, as short lines (at most {NOTES_MAX_CHARS} characters); otherwise \\"\\"", '
        '"sources": [numbers of the sources used]}'
    )
    material = _material_text(sources, conclusion)
    user = f"用户的需求：\n{idea}" + (f"\n\n已定的设置：\n{settings}" if settings else "")
    if material:
        user += f"\n\n资料：\n{material}"
    if draft and feedback:
        user += (f"\n\n上一版（在它上面修改，不要从头另写；意见没提到的部分保持原样）：\n{draft}"
                 f"\n\n{REVISE_FROM.get(feedback_from, REVISE_FROM['review'])}：\n{feedback}")
    return [{"role": "system", "content": f"You enhance a request for {WHAT[kind]}\n{rules}"}, {"role": "user", "content": user}]


# --- 复核 ---------------------------------------------------------------------------------------

REVIEW_ISSUES_MAX = 8


def review_messages(idea: str, settings: str, draft: str, *, material: str = "") -> list[dict]:
    """The reviewer reads the draft against the instructions it was written to."""
    calm = _calm_rhythm(settings)
    rhythm_check = (
        "a clear opening and an unhurried arc, intentional pauses, and a natural ending; "
        if calm else "a real 0–3 s hook; the climax and the payoff land; "
    )
    system = (
        f"You review a director's treatment for {WHAT['video']} It was written to these instructions:\n"
        f"<instructions>\n{_video_task(ENHANCED_MAX_CHARS['video'], calm)}\n</instructions>\n"
        "Check it strictly, as the last reader before production: everything the user asked for is kept; the decided "
        "settings are respected (length vs. narration density, frame, voice, subtitles, music, route per scene; no rendering style fixed unless the user asked); one core "
        f"visual metaphor carried through; {rhythm_check}pacing, shot-size contrast and transitions written per "
        "shot; route discipline (no code-drawn people, one route per shot); facts only "
        "from the material; every section present and none cut off; nothing bland, generic or slide-like. "
        "Flag only what would visibly make the film worse, each issue concrete and actionable (where, what is wrong, "
        f"what to write instead), at most {REVIEW_ISSUES_MAX}. Write in Simplified Chinese.\n"
        'Reply with one JSON object only: {"verdict": "pass" | "revise", "summary": "一句话总评", "issues": ["..."]}'
    )
    user = f"用户的需求：\n{idea}" + (f"\n\n已定的设置：\n{settings}" if settings else "")
    if material:
        user += f"\n\n资料：\n{material}"
    user += f"\n\n待复核的剧本：\n{draft}"
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


def normalize_review(raw: Any) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    issues = [clean(i, 400) for i in raw.get("issues") or [] if clean(i, 400)] if isinstance(raw.get("issues"), list) else []
    issues = issues[:REVIEW_ISSUES_MAX]
    verdict = "revise" if issues and str(raw.get("verdict") or "").strip().lower() != "pass" else "pass"
    return {"verdict": verdict, "summary": clean(raw.get("summary"), 200), "issues": issues if verdict == "revise" else []}


def _plain(text: str) -> str:
    """No line the chat would take as a file to hand over, no code fences."""
    text = re.sub(r"MEDIA:", "MEDIA：", text, flags=re.I)
    return text.replace("```", "")


def normalize_enhanced(raw: Any, kind: str, sources: list[dict]) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    enhanced = _plain(clean(raw.get("idea"), ENHANCED_MAX_CHARS[kind]))
    if not enhanced:
        raise ValueError("增强结果是空的")
    used = {int(n) for n in raw.get("sources") or [] if str(n).isdigit()} if isinstance(raw.get("sources"), list) else set()
    sources = [s for s in sources if re.match(r"https?://", str(s.get("url") or ""), re.I)]
    picked = [s for s in sources if s["n"] in used] or sources
    return {
        "idea": enhanced,
        "notes": _plain(clean(raw.get("notes"), NOTES_MAX_CHARS)),
        "sources": [{"n": s["n"], "title": clean(s.get("title"), 120), "url": s["url"]} for s in picked[:SOURCES_MAX]],
    }


# --- the job ------------------------------------------------------------------------------------


@dataclass
class Tools:
    """What a job calls (the router builds them on the request; tests stub them)."""

    # (messages) -> the model's reply text
    ask: Callable[[list[dict]], Awaitable[str]]
    # (what to look up) -> {"queries", "docs", "skipped"?} (discussions._search)
    search: Optional[Callable[[str], Awaitable[dict]]] = None
    # (kind, question, context) -> the 精答 / 讨论 chat id
    open_deeper: Optional[Callable[[str, str, str], Awaitable[str]]] = None
    # (kind, chat id) -> None while it runs, else {"status", "content", "sources"}
    deeper_result: Optional[Callable[[str, str], Awaitable[Optional[dict]]]] = None
    model_name: str = ""
    # the user's 辅助决策模型 (decision_model.decide bound to the request): (run) -> (result, trace);
    # None when none is set — the plan is then gpt-chat's alone
    decide: Optional[Callable[[Callable], Awaitable[tuple[Any, Optional[dict]]]]] = None
    # 视频剧本流程 (utils/video_script_flow.py): who writes and who reviews (video_script_flow.Actor:
    # name, ask, timeout); writer None = ``ask`` as before, reviewer None = no review
    writer: Any = None
    reviewer: Any = None


@dataclass
class Job:
    id: str
    user_id: str
    kind: str
    idea: str
    settings: str
    research: bool
    deeper: bool
    # a revision the user asked for (「我来拍板 / 我来确认」): the script / prompt in the box, what to change,
    # and the earlier result's notes / sources / run (kept)
    draft: str = ""
    feedback: str = ""
    previous: Optional[dict] = None
    # who writes / reviews, as the studio shows them: {"writer", "reviewer", "approval"}
    flow: Optional[dict] = None
    status: str = "running"
    steps: list[dict] = field(default_factory=list)
    plan: Optional[dict] = None
    run: Optional[dict] = None
    result: Optional[dict] = None
    error: str = ""
    model: str = ""
    created_at: float = field(default_factory=time.time)
    ended_at: Optional[float] = None

    def step(self, key: str, status: str = "running", detail: str = "") -> dict:
        for item in self.steps:
            if item["key"] == key:
                item.update({"status": status, **({"detail": detail} if detail else {})})
                return item
        item = {"key": key, "label": STEP_LABELS[key], "status": status, "detail": detail}
        self.steps.append(item)
        return item

    def public(self) -> dict:
        return {
            "id": self.id,
            "kind": self.kind,
            "status": self.status,
            "idea": self.idea,
            "steps": [dict(s) for s in self.steps],
            "plan": self.plan,
            "run": self.run,
            "result": self.result,
            "error": self.error,
            "model": self.model,
            "flow": self.flow,
            "createdAt": int(self.created_at * 1000),
        }


JOBS: dict[str, Job] = {}
_tasks: dict[str, asyncio.Task] = {}


def _sweep(now: Optional[float] = None) -> None:
    now = now or time.time()
    for job_id, job in list(JOBS.items()):
        if job.status != "running" and now - (job.ended_at or job.created_at) > JOB_TTL_SECONDS:
            JOBS.pop(job_id, None)


def running_for(user_id: str) -> int:
    return sum(1 for job in JOBS.values() if job.user_id == user_id and job.status == "running")


def get_job(job_id: str, user_id: str) -> Optional[Job]:
    job = JOBS.get(job_id)
    return job if job and job.user_id == user_id else None


async def _deeper(job: Job, tools: Tools, mode: str, question: str) -> str:
    """The question to 精答 / 讨论, waited for; returns its answer / conclusion ('' when there is none)."""
    label = DEEPER[mode]["label"]
    context = f"这是为下面的{'视频' if job.kind == 'video' else '图片'}准备内容。用户的需求：\n{job.idea}"
    chat_id = await tools.open_deeper(mode, question, context)
    job.run = {"kind": mode, "chatId": chat_id, "href": DEEPER[mode]["page"] + chat_id, "label": label}
    job.step(mode, "running", f"已交给{label}：{question[:80]}")
    deadline = time.time() + DEEPER_TIMEOUT_SECONDS[mode]
    while time.time() < deadline:
        found = await tools.deeper_result(mode, chat_id)
        if found is not None:
            if found.get("status") == "done" and found.get("content"):
                job.step(mode, "done", f"{label}已完成")
                return clean(found["content"], MATERIAL_MAX_CHARS)
            job.step(mode, "error", f"{label}没有完成（{found.get('status') or '出错'}），按现有信息继续")
            return ""
        await asyncio.sleep(DEEPER_POLL_SECONDS)
    job.step(mode, "error", f"{label}超过 {DEEPER_TIMEOUT_SECONDS[mode] // 60} 分钟没完成，按现有信息继续（它会在{label}页接着写）")
    return ""


async def _drafted(job: Job, tools: Tools) -> Optional[dict]:
    """gpt-chat's plan, or None when it failed."""
    from open_webui.utils.assistant_library import parse_json_object

    texts = tools.decide is not None
    try:
        text = await asyncio.wait_for(
            tools.ask(plan_messages(job.kind, job.idea, job.settings, research=job.research, deeper=job.deeper, texts=texts)),
            PLAN_TIMEOUT_SECONDS,
        )
        return normalize_plan(parse_json_object(text), research=job.research, deeper=job.deeper, texts=texts)
    except Exception as exc:  # noqa: BLE001 — enhanced without looking anything up
        log.info("studio prep %s: plan failed: %s", job.id, type(exc).__name__)
        return None


async def _decided(job: Job, tools: Tools) -> tuple[Optional[dict], Optional[dict]]:
    """({answers, reason} of the 辅助决策模型, its trace); (None, None) without one, (None, trace) when it failed."""
    if tools.decide is None:
        return None, None

    async def run(decider):
        state, questions = decision_request(job.kind, job.idea, job.settings, research=job.research, deeper=job.deeper)
        answers, reason = await decider.judge(state, questions)
        if not reason and "deeper" in answers and answers["deeper"].get("confidence") is not None:
            reason = f"把握 {answers['deeper']['confidence'] * 100:.0f}%"
        summary = {"research": answers["research"]["noul"] >= 0.5} if "research" in answers else {}
        if "deeper" in answers:
            summary["deeper"] = answers["deeper"]["choice"]
        return {"answers": answers, "reason": reason}, summary

    return await tools.decide(run)


def _writer(tools: Tools):
    """(name, ask, timeout) of who writes: the flow's writer, else the enhancement model."""
    if tools.writer is not None:
        return tools.writer.name, tools.writer.ask, tools.writer.timeout
    return tools.model_name or "模型", tools.ask, ENHANCE_TIMEOUT_SECONDS


async def _write(job: Job, tools: Tools, key: str, messages: list[dict], sources: list[dict]) -> dict:
    """One writing step; a flow writer that fails hands it to the enhancement model (said in the step)."""
    from open_webui.utils.assistant_library import parse_json_object

    name, ask, timeout = _writer(tools)
    job.step(key, "running", f"{name} 在写")
    try:
        result = normalize_enhanced(parse_json_object(await asyncio.wait_for(ask(messages), timeout)), job.kind, sources)
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        if tools.writer is None:
            raise
        why = "超时" if isinstance(exc, asyncio.TimeoutError) else (str(exc)[:120] or type(exc).__name__)
        log.info("studio prep %s: writer %s failed: %s", job.id, name, type(exc).__name__)
        fallback = tools.model_name or "模型"
        job.step(key, "running", f"{name} 没写成（{why}），改由 {fallback} 写")
        text = await asyncio.wait_for(tools.ask(messages), ENHANCE_TIMEOUT_SECONDS)
        result = normalize_enhanced(parse_json_object(text), job.kind, sources)
        name = fallback
    job.step(key, "done", f"{name} · {len(result['idea'])} 字")
    return {**result, "by": name}


async def _written(job: Job, tools: Tools, sources: list[dict], conclusion: str) -> dict:
    return await _write(job, tools, "enhance",
                        enhance_messages(job.kind, job.idea, job.settings, sources=sources, conclusion=conclusion), sources)


async def _revised(job: Job, tools: Tools, key: str, draft: str, feedback: str, source: str,
                   sources: list[dict], conclusion: str) -> dict:
    messages = enhance_messages(job.kind, job.idea, job.settings, sources=sources, conclusion=conclusion,
                                draft=draft, feedback=feedback, feedback_from=source)
    return await _write(job, tools, key, messages, sources)


async def _reviewed(job: Job, tools: Tools, result: dict, sources: list[dict], conclusion: str) -> dict:
    """The flow's review of the draft; with issues the writer revises once. A review that fails keeps the draft."""
    from open_webui.utils.assistant_library import parse_json_object

    reviewer = tools.reviewer
    job.step("review", "running", f"{reviewer.name} 在复核")
    try:
        messages = review_messages(job.idea, job.settings, result["idea"], material=_material_text(sources, conclusion))
        review = normalize_review(parse_json_object(await asyncio.wait_for(reviewer.ask(messages), reviewer.timeout)))
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        why = "超时" if isinstance(exc, asyncio.TimeoutError) else (str(exc)[:120] or type(exc).__name__)
        log.info("studio prep %s: review by %s failed: %s", job.id, reviewer.name, type(exc).__name__)
        job.step("review", "error", f"{reviewer.name} 没复核成（{why}），用初稿")
        return result
    review["by"] = reviewer.name
    if review["verdict"] == "pass":
        job.step("review", "done", f"{reviewer.name} 通过" + (f"：{review['summary']}" if review["summary"] else ""))
        return {**result, "review": review}
    job.step("review", "done", f"{reviewer.name} 提了 {len(review['issues'])} 条意见")
    feedback = "\n".join(f"{i}. {issue}" for i, issue in enumerate(review["issues"], 1))
    try:
        revised = await _revised(job, tools, "revise", result["idea"], feedback, "review", sources, conclusion)
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        log.info("studio prep %s: revision failed: %s", job.id, type(exc).__name__)
        job.step("revise", "error", "没改成，用初稿")
        return {**result, "review": {**review, "applied": False}}
    revised["review"] = {**review, "applied": True}
    if result.get("run"):
        revised["run"] = result["run"]
    return revised


def _previous_material(job: Job) -> str:
    """A user revision looks nothing up again: the earlier key facts are its material."""
    notes = clean((job.previous or {}).get("notes"), NOTES_MAX_CHARS)
    return f"上一版依据的要点：\n{notes}" if notes else ""


def _keep_previous(result: dict, previous: Optional[dict]) -> dict:
    """A user revision keeps the earlier sources, 精答 / 讨论 link and (when it wrote none) notes."""
    previous = previous if isinstance(previous, dict) else {}
    out = dict(result)
    sources = [s for s in previous.get("sources") or [] if isinstance(s, dict) and re.match(r"https?://", str(s.get("url") or ""), re.I)]
    out["sources"] = [{"n": int(s.get("n") or i), "title": clean(s.get("title"), 120), "url": str(s["url"])[:500]}
                      for i, s in enumerate(sources[:SOURCES_MAX], 1)]
    if not out.get("notes"):
        out["notes"] = _plain(clean(previous.get("notes"), NOTES_MAX_CHARS))
    run = previous.get("run")
    if isinstance(run, dict) and run.get("href") and run.get("label"):
        out["run"] = {k: str(run.get(k) or "")[:200] for k in ("kind", "chatId", "href", "label")}
    return out


async def run_job(job: Job, tools: Tools) -> None:
    from open_webui.utils.mode_chats import sources_from_docs

    sources: list[dict] = []
    conclusion = ""
    try:
        plan = {"research": False, "deeper": "none", "question": "", "search": "", "reason": ""}
        if job.research or job.deeper:
            job.step("plan")
            drafted, (decided, trace) = await asyncio.gather(_drafted(job, tools), _decided(job, tools))
            if drafted is None and decided is None:
                job.step("plan", "error", "分析没成功，直接增强")
            else:
                plan = decided_plan(drafted or plan, decided["answers"] if decided else {}, job.idea)
                # Jev gives no reason, only how sure it is: then the choice itself is said
                said = _said(plan) or ("不需要额外资料" if decided else "")
                reason = decided["reason"] if decided else plan["reason"]
                detail = "；".join(part for part in (said, reason) if part) or "不需要额外资料"
                if trace and trace["used"]:
                    detail = f"辅助决策 {trace['name']}：{detail}"
                elif trace:
                    detail += f"（辅助决策没用上：{trace.get('reason') or '调用失败'}，按原来的方式判断）"
                job.step("plan", "done", detail)
            if trace:
                plan = {**plan, "decider": trace}
            job.plan = plan

        if plan["deeper"] != "none" and tools.open_deeper and tools.deeper_result:
            try:
                conclusion = await _deeper(job, tools, plan["deeper"], plan["question"])
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                detail = getattr(exc, "detail", None) or type(exc).__name__
                log.info("studio prep %s: %s failed: %s", job.id, plan["deeper"], detail)
                job.step(plan["deeper"], "error", f"没能交给{DEEPER[plan['deeper']]['label']}：{str(detail)[:120]}")
        elif plan["research"] and tools.search:
            job.step("search")
            try:
                found = await asyncio.wait_for(tools.search(plan["search"] or job.idea[:600]), SEARCH_TIMEOUT_SECONDS)
                sources = sources_from_docs(found, SOURCES_MAX, SOURCE_EXCERPT_CHARS, question=f"{plan['search']} {job.idea[:300]}")
                job.step("search", "done" if sources else "skipped",
                         f"查到 {len(sources)} 个来源" if sources else "没有查到可用的资料")
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                log.info("studio prep %s: search failed: %s", job.id, exc)
                job.step("search", "error", f"搜索没成功：{str(exc)[:120]}")

        if job.feedback:
            result = await _revised(job, tools, "feedback", job.draft, job.feedback, "user", [], _previous_material(job))
            result = _keep_previous(result, job.previous)
        else:
            result = await _written(job, tools, sources, conclusion)
            if job.run and conclusion:
                result["run"] = dict(job.run)
            if tools.reviewer is not None and job.kind == "video":
                result = await _reviewed(job, tools, result, sources, conclusion)
        job.result = result
        job.status = "done"
    except asyncio.CancelledError:
        job.status = "cancelled"
        for item in job.steps:
            if item["status"] == "running":
                item["status"] = "skipped"
        raise
    except Exception as exc:  # noqa: BLE001
        log.info("studio prep %s failed: %s", job.id, type(exc).__name__)
        job.status = "error"
        job.error = "增强超时" if isinstance(exc, asyncio.TimeoutError) else f"增强没成功：{str(exc)[:160] or type(exc).__name__}"
        for item in job.steps:
            if item["status"] == "running":
                item.update({"status": "error"})
    finally:
        job.ended_at = time.time()
        _tasks.pop(job.id, None)


def start_job(user_id: str, *, kind: str, idea: str, settings: str, research: bool, deeper: bool, tools: Tools,
              draft: str = "", feedback: str = "", previous: Optional[dict] = None, flow: Optional[dict] = None) -> Job:
    _sweep()
    feedback = clean(feedback, FEEDBACK_MAX_CHARS)
    draft = clean(draft, DRAFT_MAX_CHARS) if feedback else ""
    job = Job(
        id=uuid.uuid4().hex,
        user_id=user_id,
        kind=kind,
        idea=clean(idea, IDEA_MAX_CHARS),
        settings=clean(settings, SETTINGS_MAX_CHARS),
        # a revision looks nothing up again
        research=research and not (draft and feedback),
        deeper=deeper and kind == "video" and not (draft and feedback),
        draft=draft,
        feedback=feedback if draft else "",
        previous=previous if draft and isinstance(previous, dict) else None,
        flow=flow,
        model=tools.model_name,
    )
    JOBS[job.id] = job
    task = asyncio.create_task(run_job(job, tools))
    _tasks[job.id] = task

    # A coroutine cancelled before it ever enters run_job cannot reach its own
    # except/finally. Confirm cancellation only once asyncio says the task ended.
    def finished(completed):
        if completed.cancelled() and job.status == "running":
            job.status = "cancelled"
            job.ended_at = time.time()
        if _tasks.get(job.id) is completed:
            _tasks.pop(job.id, None)

    task.add_done_callback(finished)
    return job


def cancel_job(job: Job) -> bool:
    task = _tasks.get(job.id)
    if task is None or task.done():
        return False
    task.cancel()
    return True


# --- the video brief: enhanced on the chat's Hermes turn ------------------------------------------
# 开始制作 starts the job and sends the brief at once with this line in it: the chat's Hermes turn
# (hermes_agent.run_hermes_agent) waits for the job — on the server, so nobody has to stay on the
# studio page — shows its steps as the reply's status, and puts the result in place of the line
# before the brief reaches Hermes or the runner.
PREP_MARK = "（制作前准备：HaloWebUI 正在增强需求，编号 {id}）"
PREP_MARK_RE = re.compile(r"^（制作前准备：HaloWebUI 正在增强需求，编号 ([0-9a-f]{32})）[ \t]*\n?", re.M)
WAIT_POLL_SECONDS = 1.0
TEXT_PARTS = ("text", "input_text")


def _text_of(content: Any) -> str:
    if isinstance(content, list):
        return "\n".join(str(part.get("text") or "") for part in content if isinstance(part, dict) and part.get("type") in TEXT_PARTS)
    return str(content or "")


def prep_job_in(content: Any) -> Optional[str]:
    """The job id a brief waits for, or None."""
    found = PREP_MARK_RE.search(_text_of(content))
    return found.group(1) if found else None


def brief_sections(result: Optional[dict]) -> str:
    """What the enhancement adds to the brief (src/lib/utils/video-brief.ts writes the same for an
    enhancement done on the page): the enhanced request, the key facts and their sources."""
    if not result or not result.get("idea"):
        return ""
    lines = ["## 增强后的需求（按当前制作设置执行；用户原话中的明确要求优先，旧增强草稿不覆盖新设置）", result["idea"].strip()]
    sources = [s for s in result.get("sources") or [] if re.match(r"https?://", str(s.get("url") or ""), re.I)]
    run = result.get("run")
    if (result.get("notes") or "").strip() or sources or run:
        lines += ["", "## 资料与依据（制作前已查好：事实和数字以此为准，不要编造）"]
        if (result.get("notes") or "").strip():
            lines.append(result["notes"].strip())
        if run:
            lines.append(f"- {run['label']}结论：HaloWebUI {run['href']}（完整内容在那里）")
        if sources:
            lines.append("- 来源：")
            for i, s in enumerate(sources, 1):
                title = " ".join(str(s.get("title") or "").split()).replace("MEDIA:", "MEDIA：")[:120] or s["url"]
                url = "".join(str(s["url"]).split())
                lines.append(f"  {i}. {title} {url}")
    return "\n".join(lines) + "\n"


def fill_brief(content: Any, result: Optional[dict]) -> Any:
    """The brief with the job's line replaced by its result (or just taken out without one)."""
    sections = brief_sections(result)

    def fill(text: str) -> str:
        return PREP_MARK_RE.sub(lambda _m: sections, text, count=1)

    if isinstance(content, list):
        return [{**part, "text": fill(str(part.get("text") or ""))} if isinstance(part, dict) and part.get("type") in TEXT_PARTS else part
                for part in content]
    return fill(str(content or ""))


def status_line(job: Job) -> str:
    """The reply's status while the job runs: its current step."""
    step = next((s for s in reversed(job.steps) if s["status"] == "running"), None) or (job.steps[-1] if job.steps else None)
    if step is None:
        return "制作前先增强需求…"
    detail = f"：{step['detail']}" if step.get("detail") else ""
    return f"制作前先增强需求 · {step['label']}{detail}"[:200]


def outcome_line(job: Optional[Job]) -> str:
    if job is None:
        return "增强任务已不在（服务重启过），按原文制作"
    if job.status != "done" or not job.result:
        return f"{job.error or '增强没成功'}，按原文制作"
    parts = [f"需求已增强（{job.result.get('by') or job.model or 'gpt-chat'}）"]
    review = job.result.get("review")
    if review:
        parts.append(f"{review['by']} 复核" + ("通过" if review["verdict"] == "pass" else f"提了 {len(review['issues'])} 条意见"
                                               + ("，已按意见修改" if review.get("applied") else "")))
    if job.result.get("run"):
        parts.append(f"参考了{job.result['run']['label']}结论")
    if job.result.get("sources"):
        parts.append(f"{len(job.result['sources'])} 个网上来源")
    return " · ".join(parts) + "，交给制作者"


async def wait_for(job: Job, on_status: Callable[[str], Awaitable[Any]]) -> Job:
    """Waits for the job, telling each new status line. Cancelled (the reply stopped): the job too."""
    said = ""
    try:
        while job.status == "running":
            line = status_line(job)
            if line != said:
                said = line
                await on_status(line)
            await asyncio.sleep(WAIT_POLL_SECONDS)
    except asyncio.CancelledError:
        cancel_job(job)
        raise
    return job
