// Star-crew profiles: self-drawn Minecraft-like pixel avatars (hair,
// outfit and accessory colours from the server profile), skill
// levels/effects, and the full crew file shown when tapping a crew
// member in any screen. The file card leads with the star's real
// Earth photo (owned copies under assets/crew-earth/, sourced via
// image search — see DATA-PLAN.md); stars without a photo yet fall
// back to the pixel icon labelled 地球形象待補.

import { useState } from "react";
import type { ApiResponse } from "./api";
import type { api } from "./api";
import rdjPhoto from "./assets/crew-earth/rdj.jpg";
import jisooPhoto from "./assets/crew-earth/jisoo.jpg";
import hemsworthPhoto from "./assets/crew-earth/hemsworth.jpg";
import jlawPhoto from "./assets/crew-earth/jlaw.jpg";
import iuPhoto from "./assets/crew-earth/iu.jpg";

/** Real Earth photos by star id, with the source page for attribution.
 *  Add an entry here when a new star joins the crew. */
const EARTH_PHOTOS: Record<string, { src: string; sourceUrl: string }> = {
  rdj: {
    src: rdjPhoto,
    sourceUrl: "https://nerdspin.com/db/titles/1522/1969",
  },
  jisoo: {
    src: jisooPhoto,
    sourceUrl: "https://printablepro.net/jisoo-amortage-review-by-jotabrasil2-album-of-the-year/",
  },
  hemsworth: {
    src: hemsworthPhoto,
    sourceUrl: "https://www.artofit.org/image-gallery/715298353350450718/",
  },
  jlaw: {
    src: jlawPhoto,
    sourceUrl: "https://wall.alphacoders.com/big.php?i=337808",
  },
  iu: {
    src: iuPhoto,
    sourceUrl: "https://thanhnienviet.vn/loai-nuoc-kem-duong-am-tu-nhien-co-gia-re-beo-giup-iu-xung-danh-my-nhan-da-khong-tuoi-mat-moc-van-cang-mong-collagen-20925110711563607.htm",
  },
};

function earthPhotoFor(crew: CrewMember) {
  if (crew.starId && EARTH_PHOTOS[crew.starId]) return EARTH_PHOTOS[crew.starId];
  return undefined;
}

type Data = ApiResponse<typeof api, "getState">;
type State = Data["state"];
type Catalog = Data["catalog"];
export type CrewMember = State["crew"][number];
export type StarProfile = Catalog["starCrewPool"][number];
type AvatarSpec = NonNullable<CrewMember["avatar"]>;

const FALLBACK_AVATAR: AvatarSpec = {
  skin: "#f0c297", hair: "#2b2118", hairStyle: "short",
  outfit: "#3f7fbf", accent: "#f2c94c", accessory: "star",
};

export function skillLevel(xp: number, catalog: Catalog): number {
  const per = catalog.skillXpPerLevel || 50;
  return Math.min(catalog.skillMaxLevel || 10, 1 + Math.floor(Math.max(0, xp) / per));
}
export function crewSkillXp(crew: CrewMember, skillId: string): number {
  return crew.skills?.find((x) => x.id === skillId)?.xp ?? 0;
}
export function teamSkillLevel(state: State, catalog: Catalog, skillId: string): number {
  const best = state.crew
    .filter((c) => c.alive !== false)
    .reduce((max, c) => Math.max(max, crewSkillXp(c, skillId)), 0);
  return skillLevel(best, catalog);
}
const bonus = (state: State, catalog: Catalog, id: string, per: number, cap: number) =>
  Math.min(cap, Math.max(0, teamSkillLevel(state, catalog, id) - 1) * per);

/** Client mirror of the server crewEffects() caps, for labels/previews. */
export function crewSkillEffects(state: State, catalog: Catalog) {
  return {
    leadershipMorale: Math.min(9, Math.max(0, teamSkillLevel(state, catalog, "leadership") - 1)),
    performanceMorale: Math.min(7, Math.max(0, teamSkillLevel(state, catalog, "performance") - 1)),
    navigationSpeed: 1 + bonus(state, catalog, "navigation", 0.01, 0.09),
    navigationFuelDiscount: bonus(state, catalog, "navigation", 0.02, 0.18),
    repairBonus: bonus(state, catalog, "repair", 0.03, 0.27),
    medicalRecovery: bonus(state, catalog, "medical", 0.04, 0.36),
    researchDiscount: bonus(state, catalog, "research", 0.02, 0.18),
    botanyGrowth: bonus(state, catalog, "botany", 0.025, 0.225),
    botanyYield: bonus(state, catalog, "botany", 0.02, 0.18),
    weaponDamage: bonus(state, catalog, "weapons", 0.025, 0.225),
    refiningYield: bonus(state, catalog, "refining", 0.025, 0.225),
    refiningTimeDiscount: bonus(state, catalog, "refining", 0.02, 0.18),
    miningYield: bonus(state, catalog, "mining", 0.03, 0.27),
    explorationBonus: bonus(state, catalog, "mining", 0.02, 0.18),
    communicationDiscount: bonus(state, catalog, "communication", 0.02, 0.18),
    scanPowerCost: Math.max(5, Math.round(8 * (1 - bonus(state, catalog, "communication", 0.03, 0.27)))),
  };
}

export function findCrewByAnyName(state: State, name: string): CrewMember | undefined {
  return state.crew.find(
    (c) => c.name === name || c.originalName === name || c.starName === name || c.shortName === name,
  );
}
/** Primary name everywhere: the original nickname (阿哲、小芸、大熊、
 *  米亞、小晴…), consistent with the mission log. The star's real name
 *  sits beside it as a subtitle: 阿哲 · 小勞勃·道尼. */
export const crewNickname = (crew: CrewMember) =>
  crew.originalName?.trim() || crew.name;
export const crewDisplayName = (crew: CrewMember) => {
  const nick = crewNickname(crew);
  return crew.starName && crew.starName !== nick
    ? `${nick} · ${crew.starName}`
    : nick;
};
/** Compact scene name tag: nickname first, star short name beside it
 *  (阿哲・道尼、米亞・勞倫斯) so lounge/cockpit tags stay phone-sized. */
export const crewTagName = (crew: CrewMember) => {
  const nick = crewNickname(crew);
  return crew.shortName && crew.shortName !== nick
    ? `${nick}・${crew.shortName}`
    : nick;
};

function HairAndAccessory({ avatar }: { avatar: AvatarSpec }) {
  const { hair, hairStyle, accessory, accent } = avatar;
  return (
    <>
      {/* hair by style */}
      {hairStyle === "long" && (
        <>
          <rect x="7" y="4" width="26" height="9" fill={hair} />
          <rect x="7" y="4" width="6" height="26" fill={hair} />
          <rect x="27" y="4" width="6" height="26" fill={hair} />
        </>
      )}
      {hairStyle === "braid" && (
        <>
          <rect x="8" y="4" width="24" height="9" fill={hair} />
          <rect x="8" y="4" width="6" height="18" fill={hair} />
          <rect x="27" y="10" width="6" height="7" fill={hair} />
          <rect x="29" y="17" width="5" height="7" fill={hair} />
          <rect x="27" y="24" width="5" height="6" fill={hair} />
        </>
      )}
      {hairStyle === "bob" && (
        <>
          <rect x="7" y="4" width="26" height="10" fill={hair} />
          <rect x="7" y="4" width="6" height="20" fill={hair} />
          <rect x="27" y="4" width="6" height="20" fill={hair} />
        </>
      )}
      {hairStyle === "curly" && (
        <>
          <rect x="8" y="3" width="8" height="8" fill={hair} />
          <rect x="15" y="2" width="10" height="9" fill={hair} />
          <rect x="24" y="3" width="8" height="8" fill={hair} />
          <rect x="8" y="9" width="5" height="10" fill={hair} />
          <rect x="27" y="9" width="5" height="10" fill={hair} />
        </>
      )}
      {hairStyle === "wavy" && (
        <>
          <rect x="8" y="4" width="24" height="8" fill={hair} />
          <rect x="8" y="8" width="5" height="14" fill={hair} />
          <rect x="27" y="8" width="5" height="14" fill={hair} />
          <rect x="12" y="10" width="7" height="4" fill={hair} />
        </>
      )}
      {hairStyle === "swept" && (
        <>
          <rect x="9" y="4" width="22" height="7" fill={hair} />
          <rect x="9" y="4" width="7" height="12" fill={hair} />
          <rect x="16" y="9" width="10" height="3" fill={hair} />
        </>
      )}
      {(hairStyle === "short" || hairStyle === "bun" || hairStyle === "buzz") && (
        <>
          <rect x="9" y="4" width="22" height={hairStyle === "buzz" ? 5 : 8} fill={hair} />
          {hairStyle === "bun" && <rect x="16" y="0" width="8" height="6" fill={hair} />}
        </>
      )}
      {/* accessories */}
      {accessory === "goatee" && (
        <>
          <rect x="15" y="24" width="10" height="4" fill={hair} />
          <rect x="17" y="21" width="6" height="2" fill={hair} />
        </>
      )}
      {accessory === "beard" && <rect x="12" y="22" width="16" height="7" fill={hair} opacity="0.9" />}
      {accessory === "glasses" && (
        <>
          <rect x="12" y="15" width="7" height="6" fill="none" stroke="#15151d" strokeWidth="1.8" />
          <rect x="21" y="15" width="7" height="6" fill="none" stroke="#15151d" strokeWidth="1.8" />
          <line x1="19" y1="17" x2="21" y2="17" stroke="#15151d" strokeWidth="1.8" />
        </>
      )}
      {accessory === "headset" && (
        <>
          <path d="M10 16 Q10 5 20 5 Q30 5 30 16" stroke="#15151d" strokeWidth="2.6" fill="none" />
          <rect x="7" y="14" width="5" height="8" fill="#15151d" />
          <rect x="28" y="14" width="5" height="8" fill="#15151d" />
          <path d="M30 22 Q28 27 23 27" stroke="#15151d" strokeWidth="2" fill="none" />
        </>
      )}
      {accessory === "cap" && (
        <>
          <rect x="8" y="3" width="24" height="7" fill={accent} />
          <rect x="24" y="9" width="12" height="3" fill={accent} />
        </>
      )}
      {accessory === "earring" && (
        <>
          <circle cx="10" cy="23" r="2" fill={accent} />
          <circle cx="30" cy="23" r="2" fill={accent} />
        </>
      )}
      {accessory === "scarf" && <rect x="11" y="28" width="18" height="5" fill={accent} />}
      {accessory === "bow" && (
        <path d="M31 8 Q38 14 31 24" stroke="#8a5a30" strokeWidth="2.6" fill="none" />
      )}
      {accessory === "mic" && (
        <>
          <line x1="31" y1="24" x2="36" y2="34" stroke="#15151d" strokeWidth="2.4" />
          <circle cx="30" cy="22" r="3.4" fill="#15151d" />
          <circle cx="30" cy="22" r="1.6" fill={accent} />
        </>
      )}
      {accessory === "leaf" && (
        <path d="M29 6 Q36 2 35 10 Q30 12 29 6 Z" fill="#5fc94e" />
      )}
      {accessory === "star" && (
        <path d="M20 31 L21.6 34.4 L25.2 34.8 L22.5 37.2 L23.3 40 L20 38 L16.7 40 L17.5 37.2 L14.8 34.8 L18.4 34.4 Z" fill={accent} />
      )}
    </>
  );
}

/** Square Minecraft-like star avatar. Accepts a crew member or a pool
 *  profile (launch preview). Dead crew render grayscale. */
export function CrewAvatar(props: {
  crew?: CrewMember;
  profile?: StarProfile;
  size?: number;
  dead?: boolean;
}) {
  const avatar = props.crew?.avatar ?? props.profile?.avatar ?? FALLBACK_AVATAR;
  const label = props.crew
    ? `${crewDisplayName(props.crew)}（${props.crew.role}）明星卡通圖示`
    : `${props.profile?.starName ?? "明星船員"}卡通圖示`;
  const size = props.size ?? 44;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      shapeRendering="crispEdges"
      className={`pixelated shrink-0 rounded border-2 border-black ${props.dead ? "grayscale" : ""}`}
      role="img"
      aria-label={label}
    >
      <rect x="0" y="0" width="40" height="40" fill={avatar.outfit} />
      <rect x="0" y="30" width="40" height="10" fill={avatar.outfit} />
      <rect x="16" y="31" width="8" height="9" fill={avatar.accent} opacity="0.9" />
      <rect x="10" y="6" width="20" height="23" fill={avatar.skin} />
      <rect x="14" y="16" width="3.4" height="4" fill="#15151d" />
      <rect x="23" y="16" width="3.4" height="4" fill="#15151d" />
      <rect x="17" y="23" width="6" height="2.2" fill="#9c5a3c" />
      <HairAndAccessory avatar={avatar} />
    </svg>
  );
}

export function CrewSkillChips(props: { crew: CrewMember; catalog: Catalog; compact?: boolean }) {
  const skills = [...(props.crew.skills ?? [])].sort((a, b) => b.xp - a.xp);
  if (skills.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {skills.map((sk, i) => {
        const def = props.catalog.crewSkills.find((x) => x.id === sk.id);
        return (
          <span
            key={sk.id}
            className={`rounded border px-1.5 py-0.5 text-[11px] font-bold ${
              i === 0
                ? "border-[var(--gold)] text-[var(--gold)]"
                : "border-[var(--border)] text-[var(--dim)]"
            }`}
            title={def?.effect}
          >
            {def?.icon ?? "⭐"} {def?.name ?? sk.id} Lv{skillLevel(sk.xp, props.catalog)}
            {props.compact ? "" : i === 0 ? "・主技能" : i === 1 ? "・副技能" : ""}
          </span>
        );
      })}
    </span>
  );
}

/** Big real Earth photo at the top of the crew file. Falls back to the
 *  Minecraft pixel icon when the star has no photo yet or it fails to
 *  load. The close button overlays the photo so it stays reachable. */
function EarthPhotoFigure(props: {
  crew: CrewMember;
  dead: boolean;
  onClose?: () => void;
}) {
  const { crew, dead } = props;
  const photo = earthPhotoFor(crew);
  const [failed, setFailed] = useState(false);
  const starLabel = crew.starName ?? crew.name;
  const closeButton = props.onClose ? (
    <button
      type="button"
      aria-label={`關閉${crew.name}檔案`}
      className="block-btn absolute right-2 top-2 z-10 bg-[var(--bg)] px-2.5 py-1 text-xs"
      onClick={props.onClose}
    >
      關閉
    </button>
  ) : null;
  if (!photo || failed) {
    return (
      <figure className="relative mb-3">
        {closeButton}
        <div className="flex flex-col items-center gap-2 rounded border-2 border-black bg-[var(--bg)] px-3 py-5">
          <CrewAvatar crew={crew} size={96} dead={dead} />
          <figcaption className="text-center text-sm text-[var(--dim)]">
            🌍 {crewDisplayName(crew)}的地球形象{failed ? "照片載入失敗，先看方塊圖示" : "待補，先看方塊圖示"}
          </figcaption>
        </div>
      </figure>
    );
  }
  return (
    <figure className="relative mb-3">
      {closeButton}
      {/* Natural aspect ratio, centred, height-capped: the whole photo
          (full face included) always shows — a wide short cover crop
          used to slice portrait headshots down to half a face. */}
      <img
        src={photo.src}
        alt={`${starLabel}在地球上的真實形象照片（全臉）`}
        className={`mx-auto block max-h-80 w-auto max-w-full rounded border-2 border-black object-contain object-center sm:max-h-96 ${dead ? "grayscale" : ""}`}
        loading="lazy"
        onError={() => setFailed(true)}
      />
      <figcaption className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs text-[var(--dim)]">
        <span>🌍 地球形象：{crewDisplayName(crew)}{dead ? "（黑白紀念）" : ""}</span>
        <a
          href={photo.sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="font-bold text-[var(--accent)] underline"
          aria-label={`${starLabel}地球形象照片來源（另開新頁）`}
        >
          照片來源 ↗
        </a>
      </figcaption>
    </figure>
  );
}

/** Floating small photo card: tapping a star crew member in the list
 *  below (or in the lounge) pops this up over the bottom of the
 *  screen — real Earth photo (full face, natural ratio, never
 *  cover-cropped) plus name/role — without taking layout space or
 *  pushing the page around. Tapping the photo or the file button
 *  opens the full crew file; the caller closes it on an outside tap,
 *  a second tap on the same crew member, or swaps it when another
 *  crew member is tapped. */
export function CrewPhotoFloat(props: {
  crew: CrewMember;
  onOpenProfile: () => void;
  onClose: () => void;
}) {
  const { crew } = props;
  const dead = crew.alive === false;
  const photo = earthPhotoFor(crew);
  const [failed, setFailed] = useState(false);
  const starLabel = crew.starName ?? crew.name;
  // z-[80] sits above lounge actors (inline zIndex reaches ~60) so OS
  // bubbles never cover the photo.
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[80] flex justify-center px-3 pb-safe">
      <div
        data-crew-float
        role="dialog"
        aria-label={`${crew.name}地球形象小照片`}
        className="crew-float-in pointer-events-auto mb-3 w-60 max-w-[calc(100vw-1.5rem)] rounded border-[3px] border-[var(--gold)] bg-[var(--surface)] p-2.5 text-center shadow-[0_6px_0_rgba(0,0,0,0.55)]"
      >
        <button
          type="button"
          aria-label={`查看${crew.name}完整檔案（點小照片）`}
          className="block w-full"
          onClick={props.onOpenProfile}
        >
          {photo && !failed ? (
            <img
              key={crew.starId ?? crew.name}
              src={photo.src}
              alt={`${starLabel}在地球上的真實形象小照片（全臉）`}
              className={`mx-auto block max-h-52 w-auto max-w-full rounded border-2 border-black object-contain object-center ${dead ? "grayscale" : ""}`}
              onError={() => setFailed(true)}
            />
          ) : (
            <span className="flex flex-col items-center gap-1.5 rounded border-2 border-black bg-[var(--bg)] px-3 py-4">
              <CrewAvatar crew={crew} size={72} dead={dead} />
              <span className="text-xs text-[var(--dim)]">🌍 地球形象待補，先看方塊圖示</span>
            </span>
          )}
        </button>
        <p className="mt-1.5 text-sm font-bold leading-snug">
          {crewNickname(crew)}
          {crew.starName && crew.starName !== crewNickname(crew) && (
            <span className="ml-1.5 font-normal text-[var(--dim)]">· {crew.starName}</span>
          )}
          <span className="ml-1.5 text-[var(--gold)]">{crew.role}</span>
          {dead && <span className="ml-1 text-xs text-[var(--dim)]">🕯 紀念</span>}
        </p>
        <p className="text-xs text-[var(--dim)]">
          🌍 地球形象
          {dead ? "" : `・健康 ${Math.round(crew.health)}%・心情 ${Math.round(crew.morale)}%`}
        </p>
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            aria-label={`開啟${crew.name}完整檔案`}
            className="block-btn min-h-10 flex-1 bg-[var(--accent)] px-2 py-1.5 text-sm text-[var(--on-accent)]"
            onClick={props.onOpenProfile}
          >
            📋 完整檔案
          </button>
          <button
            type="button"
            aria-label={`關閉${crew.name}小照片`}
            className="block-btn min-h-10 bg-[var(--surface2)] px-3 py-1.5 text-sm"
            onClick={props.onClose}
          >
            關閉
          </button>
        </div>
      </div>
    </div>
  );
}

/** Full crew file: real Earth photo first, then age, personality,
 *  catchphrase/habit, skills with XP progress and real effects,
 *  current activity, health/morale. */
export function CrewProfileCard(props: {
  crew: CrewMember;
  catalog: Catalog;
  activity?: string;
  latestOs?: string;
  onClose?: () => void;
}) {
  const { crew, catalog } = props;
  const dead = crew.alive === false;
  const skills = [...(crew.skills ?? [])].sort((a, b) => b.xp - a.xp);
  const per = catalog.skillXpPerLevel || 50;
  return (
    <div className="rounded border-2 border-[var(--gold)] bg-[var(--surface2)] p-3 text-left">
      <EarthPhotoFigure
        key={crew.starId ?? crew.name}
        crew={crew}
        dead={dead}
        onClose={props.onClose}
      />
      <div className="flex items-start gap-3">
        <CrewAvatar crew={crew} size={64} dead={dead} />
        <div className="min-w-0 flex-1">
          <p className="text-base font-bold leading-snug">
            {crewNickname(crew)}
            {crew.starName && crew.starName !== crewNickname(crew) && (
              <span className="ml-1.5 text-sm font-normal text-[var(--dim)]">· {crew.starName}</span>
            )}
            <span className="ml-2 text-sm text-[var(--gold)]">{crew.role}</span>
            {dead && <span className="ml-2 text-xs text-[var(--dim)]">🕯 黑白紀念照片</span>}
          </p>
          <p className="text-sm text-[var(--dim)]">
            船員年紀 {crew.age ?? "—"} 歲
            {props.activity ? `・目前${props.activity}` : ""}
          </p>
          <p className="mt-0.5 text-sm">
            健康 <strong className="pixel-font">{Math.round(crew.health)}%</strong>
            ・心情 <strong className="pixel-font">{Math.round(crew.morale)}%</strong>
            {dead && crew.deathCause ? `・${crew.deathCause}` : ""}
          </p>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1" aria-label={`${crew.name}個性`}>
        {(crew.personality ?? []).map((trait) => (
          <span key={trait} className="rounded bg-[var(--bg)] px-2 py-0.5 text-xs font-bold text-[var(--accent)]">
            {trait}
          </span>
        ))}
      </div>
      {crew.catchphrase && (
        <p className="mt-2 text-sm">💬 口頭禪：「{crew.catchphrase}」</p>
      )}
      {crew.habit && <p className="mt-0.5 text-sm text-[var(--dim)]">習慣：{crew.habit}</p>}
      {crew.earthActorNote && (
        <p className="mt-0.5 text-sm text-[var(--dim)]">🎬 地球演員梗：{crew.earthActorNote}</p>
      )}
      <div className="mt-2 space-y-1.5" aria-label={`${crew.name}專業技能`}>
        {skills.map((sk, i) => {
          const def = catalog.crewSkills.find((x) => x.id === sk.id);
          const level = skillLevel(sk.xp, catalog);
          const progress = level >= (catalog.skillMaxLevel || 10)
            ? 100
            : Math.round(((sk.xp % per) / per) * 100);
          return (
            <div key={sk.id}>
              <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                <strong>{def?.icon ?? "⭐"} {def?.name ?? sk.id}</strong>
                <span className="pixel-font font-bold text-[var(--gold)]">Lv{level}</span>
                <span className="text-xs text-[var(--dim)]">
                  {i === 0 ? "主技能" : i === 1 ? "副技能" : "學到的技能"}・經驗 {sk.xp}
                  {level >= (catalog.skillMaxLevel || 10) ? "・已滿級" : `・距 Lv${level + 1} 還差 ${per - (sk.xp % per)}`}
                </span>
                <span className="text-xs text-[var(--accent)]">{def?.effect}</span>
              </p>
              <div
                className="mt-0.5 h-2.5 overflow-hidden rounded border-2 border-black bg-[var(--bg)]"
                role="progressbar"
                aria-valuenow={progress}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`${crew.name}${def?.name ?? sk.id}經驗進度`}
              >
                <div className="h-full bg-[var(--gold)]" style={{ width: `${progress}%` }} />
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-[var(--dim)]">
        技能會隨任務行動與船員互相教學提升；全船取每項技能最高者計算加成（有上限）。
        {crew.profileModel ? `檔案來源：${crew.profileModel}。` : ""}
      </p>
      {props.latestOs && (
        <p className="mt-1 text-sm">💭 最新 OS：「{props.latestOs}」</p>
      )}
    </div>
  );
}

/** Team-wide skill bonus summary chips for the cabin panel. */
export function TeamSkillSummary(props: { state: State; catalog: Catalog }) {
  const fx = crewSkillEffects(props.state, props.catalog);
  const pct = (v: number) => `+${Math.round(v * 100)}%`;
  const items = [
    fx.leadershipMorale + fx.performanceMorale > 0
      ? `🎤 指揮＋表演心情 +${fx.leadershipMorale + fx.performanceMorale}` : null,
    fx.navigationFuelDiscount > 0 ? `🚀 導航燃料 -${Math.round(fx.navigationFuelDiscount * 100)}%` : null,
    fx.repairBonus > 0 ? `🔧 維修 ${pct(fx.repairBonus)}` : null,
    fx.medicalRecovery > 0 ? `🩺 健康恢復 ${pct(fx.medicalRecovery)}` : null,
    fx.researchDiscount > 0 ? `🔬 研發成本 -${Math.round(fx.researchDiscount * 100)}%` : null,
    fx.botanyGrowth > 0 ? `🌿 植物成長 ${pct(fx.botanyGrowth)}` : null,
    fx.weaponDamage > 0 ? `🎯 武器傷害 ${pct(fx.weaponDamage)}` : null,
    fx.refiningYield > 0 ? `🧪 精煉產量 ${pct(fx.refiningYield)}` : null,
    fx.explorationBonus > 0 ? `⛏️ 探險物資 ${pct(fx.explorationBonus)}` : null,
    `📡 AI 掃描電力 -${fx.scanPowerCost}`,
  ].filter(Boolean) as string[];
  return (
    <div className="mt-2 rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2.5 py-2">
      <p className="text-sm font-bold">⭐ 船員技能加成（全船生效）</p>
      <p className="mt-1 flex flex-wrap gap-1">
        {items.map((item) => (
          <span key={item} className="rounded bg-[var(--bg)] px-1.5 py-0.5 text-[11px] font-bold text-[var(--accent)]">
            {item}
          </span>
        ))}
      </p>
    </div>
  );
}
