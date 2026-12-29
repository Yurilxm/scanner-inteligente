// Segunda leva: vencidas, boleto repetido, foto trocada e bloqueio por tempo, com SQL de verdade
import * as db from '../src/db/database';
import { createProfile, setActiveProfileId } from '../src/db/profiles';
import { emptyCommit } from '../src/sync/model';
import { dueLabel, dueStatus, dueSummary } from '../src/utils/due';
import { offsetDateISO } from '../src/utils/format';
import { LOCK_TOLERANCE_MS, needsAppPin, relockAfterBackground, setAppPin, setAppSettingValue, tryUnlockApp } from '../src/utils/perfil';

jest.mock('expo-sqlite', () => jest.requireActual('../test-utils/nodeSqlite'));

const LINE = '34191790010104351004791020150008291070026000';
const boleto = (over = {}) => ({ documentType: 'BOLETO' as const, issuer: 'ENEL', referenceMonth: null, cnpj: null, cpf: null, totalAmountCents: 100, dueDate: null, boletoLine: null, ...over });
let casa: string;
let trabalho: string;

beforeAll(() => {
  casa = createProfile({ name: 'Casa', color: '#000', icon: 'home' });
  trabalho = createProfile({ name: 'Trabalho', color: '#000', icon: 'home' });
  setActiveProfileId(casa);
  db.changeProfile(casa);
  db.initDatabase();
});
beforeEach(() => db.clearAllData());

describe('contas vencidas', () => {
  const now = new Date('2026-12-29T22:30:00');

  it('classifica e descreve pelo dia do celular', () => {
    expect(dueStatus({ dueDate: '2026-12-28', isPaid: 0 }, now)).toBe('overdue');
    expect(dueStatus({ dueDate: '2026-12-29', isPaid: 0 }, now)).toBe('today');
    expect(dueStatus({ dueDate: '2026-12-30', isPaid: 0 }, now)).toBeNull();
    expect(dueStatus({ dueDate: '2026-12-01', isPaid: 1 }, now)).toBeNull();
    expect(dueStatus({ dueDate: null, isPaid: 0 }, now)).toBeNull();
    expect(dueLabel({ dueDate: '2026-12-28' }, now)).toBe('Vencida ontem');
    expect(dueLabel({ dueDate: '2026-12-19' }, now)).toBe('Vencida há 10 dias');
    expect(dueLabel({ dueDate: '2026-12-29' }, now)).toBe('Vence hoje');
    expect(dueSummary({ overdue: 2, dueToday: 1 })).toBe('2 contas vencidas · 1 vence hoje');
    expect(dueSummary({ overdue: 0, dueToday: 0 })).toBeNull();
  });

  it('conta só as não pagas e não excluídas', () => {
    db.saveDocument('', '', boleto({ dueDate: offsetDateISO(-3) }));
    db.saveDocument('', '', boleto({ dueDate: offsetDateISO(-3) }), '2026-12-01');
    db.deleteDocumentById(db.saveDocument('', '', boleto({ dueDate: offsetDateISO(-3) })));
    db.saveDocument('', '', boleto({ dueDate: offsetDateISO(0) }));
    db.saveDocument('', '', boleto({ dueDate: offsetDateISO(1) }));
    db.saveDocument('', '', boleto());
    expect(db.countProfileDocuments(casa)).toEqual({ total: 5, pending: 4, overdue: 1, dueToday: 1 });
  });
});

describe('boleto repetido', () => {
  const line = `${LINE}000`.slice(0, 47);

  it('acha em qualquer gaveta, com ou sem pontuação, e ignora excluída', () => {
    expect(db.findDuplicateBoleto(line)).toBeNull();
    const id = db.saveDocument('', '', boleto({ boletoLine: line }));
    const spaced = `${line.slice(0, 5)}.${line.slice(5, 10)} ${line.slice(10)}`;
    expect(db.findDuplicateBoleto(spaced)).toMatchObject({ id, issuer: 'ENEL', gaveta: 'Casa', isPaid: 0 });
    db.moveDocumentToProfile(id, trabalho);
    expect(db.findDuplicateBoleto(line)).toMatchObject({ id, gaveta: 'Trabalho' });
    db.deleteDocumentInProfile(trabalho, id);
    expect(db.findDuplicateBoleto(line)).toBeNull();
  });

  it('sem linha ou com linha incompleta, não acusa', () => {
    db.saveDocument('', '', boleto({ boletoLine: '123' }));
    expect(db.findDuplicateBoleto('123')).toBeNull();
    expect(db.findDuplicateBoleto(null)).toBeNull();
  });
});

describe('foto trocada', () => {
  const photoNew = (id: string, profile = casa) => db.loadSyncSnapshot(profile).photoNew?.[id];

  it('marca para envio, e remover desfaz a marca', () => {
    const id = db.saveDocument('file:///a.jpg', '', boleto());
    expect(photoNew(id)).toBeUndefined();
    db.updateDocumentImage(id, 'file:///b.jpg');
    expect(photoNew(id)).toMatch(/^r:\d{4}/);
    expect(db.isPhotoInUse(casa, 'file:///a.jpg')).toBe(false);
    expect(db.isPhotoInUse(casa, 'file:///b.jpg')).toBe(true);
    db.updateDocumentImage(id, '');
    expect(photoNew(id)).toBeUndefined();
  });

  it('trocar de novo durante a rodada mantém a segunda pendente', async () => {
    const id = db.saveDocument('file:///a.jpg', '', boleto());
    db.updateDocumentImage(id, 'file:///b.jpg');
    const seen = db.loadSyncSnapshot(casa);
    const commit = { ...emptyCommit(seen.cursor), meta: { [`photoNew:${id}`]: null } };
    await new Promise(resolve => setTimeout(resolve, 5));
    db.updateDocumentImage(id, 'file:///c.jpg');
    db.commitSync(casa, commit, seen);
    expect(photoNew(id)).toBeDefined();
    db.commitSync(casa, commit, db.loadSyncSnapshot(casa));
    expect(photoNew(id)).toBeUndefined();
  });

  it('conta movida leva a foto para a nuvem da outra gaveta', () => {
    const id = db.saveDocument('file:///a.jpg', '', boleto());
    db.moveDocumentToProfile(id, trabalho);
    expect(photoNew(id, trabalho)).toBeDefined();
  });
});

describe('bloqueio depois de um tempo fora', () => {
  afterEach(() => { setAppPin(null); setAppSettingValue('use_biometrics', 'false'); });

  it('tolera a troca rápida e pede o PIN depois', () => {
    setAppPin('1234');
    expect(needsAppPin()).toBe(false);
    expect(relockAfterBackground(1000, 1000 + LOCK_TOLERANCE_MS - 1)).toBe(false);
    expect(needsAppPin()).toBe(false);
    expect(relockAfterBackground(1000, 1000 + LOCK_TOLERANCE_MS)).toBe(true);
    expect(needsAppPin()).toBe(true);
    expect(tryUnlockApp('1234')).toBeNull();
    expect(needsAppPin()).toBe(false);
  });

  it('atrasar o relógio não evita o bloqueio; sem proteção, nunca bloqueia', () => {
    expect(relockAfterBackground(0, LOCK_TOLERANCE_MS * 10)).toBe(false);
    setAppPin('1234');
    expect(relockAfterBackground(5000, 1000)).toBe(true);
  });
});

it('nenhum arquivo do app tem acento corrompido', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs'), path = require('path');
  const root = process.cwd();
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e: { name: string; isDirectory(): boolean }) =>
    e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []);
  const broken = [path.join(root, 'app.json'), ...files(path.join(root, 'src'))]
    .filter(f => /[\u00c2\u00c3][\u0080-\u00bf\u0192\u201a]/.test(fs.readFileSync(f, 'utf8')));
  expect(broken).toEqual([]);
});
