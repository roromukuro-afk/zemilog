import Dexie, { type EntityTable, type Table } from 'dexie'
import { dbName, spaceId } from './spaces'
import { installOutbox } from './outbox'
import { installStamps } from './stamp'

export type Id = string

/** 研究テーマ。parentId で何段でも入れ子にできる */
export interface Page {
  id: Id; parentId: Id | null; title: string; color: number
  status: 'active' | 'paused' | 'done'; body: string; order: number; createdAt: number; updatedAt: number
}
export interface Gap { start: number; end: number; reason: string }
export interface Speaker { id: string; name?: string; memberId?: Id; color: number; seconds: number; centroid?: number[] }
export type AsrState = 'none' | 'queued' | 'running' | 'done' | 'error'
export interface Recording {
  id: Id; pageId: Id | null; title: string; createdAt: number; duration: number
  status: 'recording' | 'saved'; source: 'mic' | 'import' | 'text'; participants: Id[]; speakerCount?: number
  gaps: Gap[]; recovered?: boolean
  asr: AsrState; asrEngine?: 'local' | 'gemini'; asrProgress?: number; asrStage?: string; asrError?: string
  speakers: Speaker[]; summary?: string
  /** 聞き終えた種類 */
  ears?: Ear[]
  /** AIと広げた内容（要点・別の見方・検索語） */
  grow?: Grow
}
export interface Grow { at: number; points: { text: string; uttIds: Id[] }[]; views: { id: Id; kind: 'counter' | 'premise' | 'gap' | 'example' | 'question'; text: string; why: string; uttIds: Id[]; /** 論点に加えたか */ kept?: boolean }[]; searches: { q: string; why: string }[] }
/** 録音の実体。長時間でも壊れないよう約10分ごとに独立したファイルへ分ける */
export interface Part {
  id: Id; recordingId: Id; idx: number; offset: number; duration: number; mime: string; size: number
  state: 'open' | 'closed'
  /** 以前の版で保存したものだけが持つ。中身は db/bin.ts の partBlob で取り出す */
  blob?: Blob
}
/** 録音中に数秒ごとに書き込む断片。part が閉じると結合して消す */
export interface Chunk { partId: Id; seq: number; recordingId: Id; data: ArrayBuffer }
export interface Fix { at: number; wrong: string; right: string; reason: string }
export interface Utterance {
  id: Id; recordingId: Id; start: number; end: number; spk: string; text: string; raw: string
  low: [number, number][]; edited?: boolean; fixes?: Fix[]; learned?: { wrong: string; right: string }[]
  /** 指摘されたが「このままでよい」とした語 */
  ok?: string[]
  /** 本文がどの聞き取りによるものか（なければ録音の asrEngine） / ほかの聞き取り */
  by?: Ear; alts?: Alt[]
}
/** 聞き取りの種類: 端末内 / 高精度（パソコン） / Gemini / ほかのアプリ */
export type Ear = 'sense' | 'haas' | 'gemini' | 'other'
export interface Alt { by: Ear; text: string; /** ほかのアプリの名前など */ name?: string }
export type MarkKind = 'bookmark' | 'memo' | 'photo' | 'ref'
export interface Mark {
  id: Id; recordingId: Id; t: number; kind: MarkKind; label: string; text: string; fileId?: Id; refId?: Id; createdAt: number
}
export type RefType = 'article' | 'book' | 'web' | 'file'
export interface Ref {
  id: Id; pageIds: Id[]; type: RefType; title: string; authors: string[]; year: string; container: string
  volume: string; issue: string; pages: string; publisher: string; doi: string; url: string; abstract: string
  tags: string[]; status: 'unread' | 'reading' | 'read'; note: string; citeKey: string; fileIds: Id[]; createdAt: number; updatedAt: number
}
export interface FileRec { id: Id; name: string; mime: string; size: number; text: string; createdAt: number; /** 以前の版で保存したものだけが持つ */ blob?: Blob }
/** PDF に引いた線。位置はページの幅・高さに対する割合で持ち、表示倍率に左右されない */
export interface Highlight { id: Id; fileId: Id; page: number; rects: [number, number, number, number][]; text: string; color: number; note: string; createdAt: number }
export type NodeType = 'issue' | 'claim' | 'evidence' | 'counter' | 'question' | 'answer' | 'decision' | 'open' | 'todo'
/** 議論の構造（論点の木） */
export interface DNode {
  id: Id; recordingId: Id; pageId: Id | null; parentId: Id | null; type: NodeType; text: string; spk?: string
  uttIds: Id[]; order: number; done?: boolean; origin: 'manual' | 'ai' | 'auto'
}
/** 論点が回をまたいでどう進んだか（テーマごとに1つ） */
export type StepKind = 'raise' | 'deepen' | 'counter' | 'revise' | 'shift' | 'settle' | 'hold'
export interface Step { recordingId: Id; kind: StepKind; text: string; uttIds: Id[]; spk?: string }
export interface Thread { id: Id; title: string; status: 'open' | 'settled' | 'dropped'; steps: Step[]; by: 'ai' | 'cue' | 'me' }
/** 考えの変化。by が cue のものは、手がかり語で見つけた発言そのもの（to だけを持つ） */
export interface Shift { id: Id; recordingId: Id; from: string; to: string; why: string; spk?: string; uttIds: Id[]; prev?: { recordingId: Id; uttIds: Id[] }; by: 'ai' | 'cue' | 'me' }
export interface Evolution { id: Id; updatedAt: number; ai: boolean; recIds: Id[]; overview: string; threads: Thread[]; shifts: Shift[] }
/** 文献の比較表。cells の鍵は「文献ID:観点ID」 */
export interface Col { id: string; name: string; hint: string }
export interface Cell { text: string; quote?: string; fileId?: Id; page?: number; by: 'ai' | 'cue' | 'me'; ok?: boolean; /** 引用が原文に見つからなかった */ lost?: boolean; /** AIが読んだが、本文に記載がなかった */ none?: boolean }
export type FindingKind = 'agree' | 'differ' | 'trend' | 'gap'
export interface Finding { id: Id; kind: FindingKind; text: string; refIds: Id[]; by: 'ai' | 'me' }
export interface Review { id: Id; pageId: Id | null; title: string; refIds: Id[]; cols: Col[]; cells: Record<string, Cell>; findings: Finding[]; createdAt: number; updatedAt: number }
export type ConceptKind = 'concept' | 'method' | 'person' | 'work' | 'data'
export interface Concept { id: Id; label: string; kind: ConceptKind; aliases: string[]; note: string; origin: 'manual' | 'ai' | 'auto'; createdAt: number }
export interface Edge { id: Id; from: Id; to: Id; label: string; origin: 'manual' | 'ai' | 'auto'; weight: number }
/** 概念がどの録音・文献・テーマに現れるか */
export interface Mention { id: string; conceptId: Id; kind: 'recording' | 'ref' | 'page'; targetId: Id; uttIds: Id[]; count: number }
export interface Rule { id: Id; wrong: string; right: string; pageId: Id | null; hits: number; enabled: boolean; createdAt: number }
export interface Term { id: Id; term: string; note: string; pageId: Id | null; createdAt: number }
export interface Member { id: Id; name: string; color: number; voice?: number[]; voiceSec: number; createdAt: number }
export interface Doc { id: Id; pageId: Id | null; recordingId: Id | null; template: string; title: string; body: string; createdAt: number; updatedAt: number }
export interface Common { id: string; name: string; color?: number; at?: number }
export interface Setting { key: string; value: unknown }
/** 文字起こしの途中経過。中断しても続きから再開できる */
export interface Segment {
  id: string; recordingId: Id; partId: Id; start: number; end: number
  result: { utts: { start: number; end: number; k: number; text: string; low: [number, number][] }[]; centroids: (number[] | null)[]; seconds: number[] }
}

export class ZemiDB extends Dexie {
  pages!: EntityTable<Page, 'id'>
  recordings!: EntityTable<Recording, 'id'>
  parts!: EntityTable<Part, 'id'>
  chunks!: Table<Chunk, [string, number]>
  utterances!: EntityTable<Utterance, 'id'>
  marks!: EntityTable<Mark, 'id'>
  refs!: EntityTable<Ref, 'id'>
  files!: EntityTable<FileRec, 'id'>
  nodes!: EntityTable<DNode, 'id'>
  concepts!: EntityTable<Concept, 'id'>
  edges!: EntityTable<Edge, 'id'>
  mentions!: EntityTable<Mention, 'id'>
  rules!: EntityTable<Rule, 'id'>
  terms!: EntityTable<Term, 'id'>
  members!: EntityTable<Member, 'id'>
  docs!: EntityTable<Doc, 'id'>
  settings!: EntityTable<Setting, 'key'>
  segments!: EntityTable<Segment, 'id'>
  highlights!: EntityTable<Highlight, 'id'>
  evolutions!: EntityTable<Evolution, 'id'>
  reviews!: EntityTable<Review, 'id'>
  /** Claude アプリに手渡しで頼んでいる依頼と、預かった返事（バックアップには含めない） */
  chats!: EntityTable<{ id: string; title: string; text: string; schema: object; route: string; at: number; reply?: string }, 'id'>
  tombs!: EntityTable<import('./stamp').Tomb, 'id'>
  trash!: EntityTable<import('./trash').TrashItem, 'id'>
  /** 同期: 送る前の変更の控え / 最後に送受信した内容の印 */
  outbox!: EntityTable<import('./outbox').Out, 'key'>
  known!: EntityTable<{ key: string; h: string }, 'key'>
  /** 保存先に預けた音声とファイル（n は分けた数） */
  cloud!: EntityTable<{ id: Id; n: number; size: number }, 'id'>
  /** 端末のあいだで共通のこと（ワークスペースの名前、つながっている端末） */
  common!: EntityTable<Common, 'id'>
  /** このワークスペースの同期の設定と進み具合。鍵を含むので、バックアップには入れない */
  sync!: Table<import('../sync/engine').SyncRow, string>
  bin!: Table<{ id: Id; seq: number; data: ArrayBuffer }, [string, number]>
  constructor(name = 'zemilog') {
    super(name)
    this.version(1).stores({
      pages: 'id, parentId, updatedAt',
      recordings: 'id, pageId, createdAt, status, asr',
      parts: 'id, recordingId, [recordingId+idx]',
      chunks: '[partId+seq], recordingId',
      utterances: 'id, recordingId, [recordingId+start]',
      marks: 'id, recordingId, [recordingId+t], refId',
      refs: 'id, *pageIds, type, updatedAt, doi',
      files: 'id',
      nodes: 'id, recordingId, pageId, parentId, type',
      concepts: 'id, label',
      edges: 'id, from, to',
      mentions: 'id, conceptId, targetId',
      rules: 'id, wrong',
      terms: 'id, term',
      members: 'id, name',
      docs: 'id, pageId, recordingId, updatedAt',
      settings: 'key',
      segments: 'id, recordingId',
    })
    this.version(2).stores({ bin: '[id+seq], id' })
    this.version(3).stores({ trash: 'id, at' })
    this.version(4).stores({ highlights: 'id, fileId' })
    this.version(5).stores({ evolutions: 'id', reviews: 'id, pageId, updatedAt' })
    this.version(6).stores({ chats: 'id, at' })
    this.version(7).stores({ tombs: 'id, at' })
    this.version(8).stores({ outbox: 'key', known: 'key', cloud: 'id', common: 'id', sync: 'id' })
    installStamps(this); installOutbox(this)
  }
}
/** 今開いているワークスペースのデータ */
export const db = new ZemiDB(dbName(spaceId))
export const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 20)
