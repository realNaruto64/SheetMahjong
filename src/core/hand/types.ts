/** Tile kinds 0–33: 0–8 man, 9–17 pin, 18–26 sou, 27–30 E S W N, 31–33 haku hatsu chun. */
export type Kind = number;

/** Concealed-part decomposition of a complete hand (winning tile included). */
export type Decomposition =
  | { form: 'normal'; pair: Kind; sets: { type: 'run' | 'triplet'; kind: Kind }[] } // run kind = lowest tile
  | { form: 'chiitoi'; pairs: Kind[] }
  | { form: 'kokushi'; pair: Kind };

export interface Meld {
  type: 'chi' | 'pon' | 'minkan' | 'ankan' | 'kakan';
  kind: Kind; // chi: lowest kind of the run; otherwise the repeated kind
}
