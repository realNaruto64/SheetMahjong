import type { PlayerAction } from '../core/actions/actions.ts';
import { isRedFive, tileKind } from '../core/tiles/tiles.ts';
import type { RedFives, Tile } from '../core/tiles/tiles.ts';
import type { PlayerView } from './player-view.ts';

/** 牌種の並び（0〜8萬子、9〜17筒子、18〜26索子）に対応するスート表記。 */
const SUITS = ['萬', '筒', '索'] as const;
/** 牌種 27〜33 の字牌表記。 */
const HONORS = ['東', '南', '西', '北', '白', '發', '中'] as const;

export function kindText(kind: number): string {
  return kind < 27 ? `${kind % 9 + 1}${SUITS[Math.floor(kind / 9)]}` : HONORS[kind - 27];
}

export function tileText(tile: Tile, redFives: RedFives): string {
  return `${isRedFive(tile, redFives) ? '赤' : ''}${kindText(tileKind(tile))}`;
}

export interface ActionOption {
  label: string;
  action: PlayerAction;
}

function chiText(kind: number): string {
  const low = kind % 9 + 1;
  return `チー ${low}-${low + 1}-${low + 2}${SUITS[Math.floor(kind / 9)]}`;
}

function calledKind(view: PlayerView): number {
  if (view.phase !== 'WAITING_REACTIONS') throw new Error('No called tile outside reactions');
  return tileKind(view.target.tile);
}

function label(action: PlayerAction, view: PlayerView, redFives: RedFives): string {
  const drawn = view.phase === 'LOBBY' ? null : view.drawn;
  switch (action.type) {
    case 'READY':
      return '準備完了';
    case 'DISCARD': {
      const tsumogiri = action.tile === drawn ? '（ツモ切り）' : '';
      return `${action.riichi ? 'リーチ ' : ''}打 ${tileText(action.tile, redFives)}${tsumogiri}`;
    }
    case 'TSUMO':
      return 'ツモ';
    case 'RON':
      return 'ロン';
    case 'KYUSHU':
      return '九種九牌';
    case 'PASS':
      return 'パス';
    case 'PON':
      return `ポン ${kindText(calledKind(view))}`;
    case 'MINKAN':
      return `カン ${kindText(calledKind(view))}`;
    case 'CHI':
      return chiText(action.kind);
    case 'ANKAN':
      return `暗槓 ${kindText(action.kind)}`;
    case 'KAKAN':
      return `加槓 ${kindText(action.kind)}`;
  }
}

/** 和了や鳴きなどを先頭に置き、打牌は手牌順に並べてツモ切りを末尾に置く。 */
export function actionOptions(view: PlayerView, redFives: RedFives): ActionOption[] {
  const seen = new Set<string>();
  const out: ActionOption[] = [];
  const drawn = view.phase === 'LOBBY' ? null : view.drawn;
  const order = (action: PlayerAction) => {
    if (action.type !== 'DISCARD') return -1;
    return action.tile === drawn ? Number.MAX_SAFE_INTEGER : action.tile;
  };
  for (const action of [...view.actions].sort((a, b) => order(a) - order(b))) {
    const text = label(action, view, redFives);
    if (seen.has(text)) continue;
    seen.add(text);
    out.push({ label: text, action });
  }
  return out;
}
