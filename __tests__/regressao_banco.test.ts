// Achados críticos da auditoria no banco local, com SQL de verdade
import * as SQLite from 'expo-sqlite';
import * as db from '../src/db/database';
import { createProfile, setActiveProfileId } from '../src/db/profiles';
import { applyIncoming, emptyCommit } from '../src/sync/model';

jest.mock('expo-sqlite', () => jest.requireActual('../test-utils/nodeSqlite'));

const fields = { documentType: 'BOLETO' as const, issuer: 'ENEL', referenceMonth: null, cnpj: null, cpf: null, totalAmountCents: 100, dueDate: '2099-01-10', boletoLine: null };
const rawDb = (profile: string) => SQLite.openDatabaseSync(db.profileDbName(profile));
const newProfile = (name: string) => createProfile({ name, color: '#000', icon: 'account' });
const OLD = '2020-01-01T00:00:00.000Z';
let profile: string;

beforeAll(() => {
  profile = newProfile('Teste');
  setActiveProfileId(profile);
  db.changeProfile(profile);
  db.initDatabase();
});

describe('C3: conta desmarcada não volta a ficar paga', () => {
  const unmarked = () => {
    const id = db.saveDocument('file:///a.jpg', 'x', fields, '2026-12-01', 'nota');
    db.togglePaidStatus(id, 1);
    return id;
  };

  it('trocar ou remover a foto não mexe no pagamento nem nos campos', () => {
    const id = unmarked();
    const before = db.getDocumentById(id)!;
    db.updateDocumentImage(id, '');
    expect(db.getDocumentById(id)).toMatchObject({
      imageUri: '', isPaid: 0, paymentDate: '2026-12-01', issuer: 'ENEL', observacao: 'nota', contentDirty: 1,
      paymentUpdatedAt: before.paymentUpdatedAt,
    });
  });

  it('salvar a edição sem data mantém pendente e guarda a data antiga', () => {
    const id = unmarked();
    db.updateDocument(id, '', 'x', fields, null, null);
    expect(db.getDocumentById(id)).toMatchObject({ isPaid: 0, paymentDate: '2026-12-01' });
  });

  it('corrigir só o conteúdo não reenvia o pagamento; mudar a data, sim', () => {
    const id = db.saveDocument('', 'x', fields, '2026-12-01');
    rawDb(profile).runSync('UPDATE documents SET paymentDirty = 0, paymentUpdatedAt = ? WHERE id = ?', OLD, id);
    db.updateDocument(id, '', 'x', { ...fields, totalAmountCents: 200 }, '2026-12-01', null);
    expect(db.getDocumentById(id)).toMatchObject({ totalAmountCents: 200, isPaid: 1, paymentDirty: 0, paymentUpdatedAt: OLD });
    db.updateDocument(id, '', 'x', fields, '2026-12-05', null);
    const changed = db.getDocumentById(id)!;
    expect(changed).toMatchObject({ isPaid: 1, paymentDate: '2026-12-05', paymentDirty: 1 });
    expect(changed.paymentUpdatedAt).not.toBe(OLD);
  });
});

describe('C5: gravar a sincronização não atropela edição feita no meio', () => {
  const remoteContent = (id: string, updatedAt: string) => ({
    kind: 'document' as const, id, serverUpdatedAt: updatedAt, deleted: false as const,
    content: { ...fields, issuer: 'DA NUVEM', ocrText: null, createdAt: OLD, updatedAt, hasPhoto: false },
  });
  const setup = () => {
    const id = db.saveDocument('', 'x', fields);
    rawDb(profile).runSync('UPDATE documents SET updatedAt = ?, paymentUpdatedAt = ? WHERE id = ?', OLD, OLD, id);
    return { id, snapshot: db.loadSyncSnapshot(profile) };
  };
  const commitOf = (snapshot: ReturnType<typeof db.loadSyncSnapshot>, id: string, at: string) => {
    const applied = applyIncoming(snapshot, [
      remoteContent(id, at),
      { kind: 'payment', id, serverUpdatedAt: at, payment: { isPaid: 1, paymentDate: '2020-02-02', paymentUpdatedAt: at } },
    ]);
    return { ...emptyCommit(applied.cursor), contents: applied.contents, payments: applied.payments };
  };

  it('a versão enviada deixa de estar pendente; a editada depois, não', () => {
    const { id, snapshot } = setup();
    const commit = { ...emptyCommit(snapshot.cursor), clearContent: [id], clearPayment: [id] };
    db.updateDocumentIssuer(id, 'EDITADA');
    db.commitSync(profile, commit, snapshot);
    expect(db.getDocumentById(id)).toMatchObject({ issuer: 'EDITADA', contentDirty: 1, paymentDirty: 0 });
  });

  it('edição local mais nova que a da nuvem fica; sem edição, vale a da nuvem', () => {
    const edited = setup();
    db.updateDocumentIssuer(edited.id, 'EDITADA');
    db.togglePaidStatus(edited.id, 0, '2026-12-09');
    db.commitSync(profile, commitOf(edited.snapshot, edited.id, '2020-02-02T00:00:00.000Z'), edited.snapshot);
    expect(db.getDocumentById(edited.id)).toMatchObject({ issuer: 'EDITADA', paymentDate: '2026-12-09', contentDirty: 1, paymentDirty: 1 });

    const untouched = setup();
    db.commitSync(profile, commitOf(untouched.snapshot, untouched.id, '2020-02-02T00:00:00.000Z'), untouched.snapshot);
    expect(db.getDocumentById(untouched.id)).toMatchObject({ issuer: 'DA NUVEM', isPaid: 1, paymentDate: '2020-02-02', contentDirty: 0, paymentDirty: 0 });
  });

  it('versão da nuvem ainda mais nova que a edição vence', () => {
    const { id, snapshot } = setup();
    db.updateDocumentIssuer(id, 'EDITADA');
    db.commitSync(profile, commitOf(snapshot, id, '2099-01-01T00:00:00.000Z'), snapshot);
    expect(db.getDocumentById(id)).toMatchObject({ issuer: 'DA NUVEM', contentDirty: 0 });
  });
});

describe('C7: observação', () => {
  it('vai junto ao mover de gaveta e entra no que é sincronizado', () => {
    const target = newProfile('Destino');
    const id = db.saveDocument('', 'x', fields, null, 'pagar no débito');
    db.moveDocumentToProfile(id, target);
    expect(db.loadSyncSnapshot(target).documents.find(d => d.id === id)?.observacao).toBe('pagar no débito');
  });

  it('conta vinda de um app antigo (sem o campo) não apaga a observação daqui', () => {
    const id = db.saveDocument('', 'x', fields, null, 'minha nota');
    const applied = applyIncoming(db.loadSyncSnapshot(profile), [{
      kind: 'document', id, serverUpdatedAt: '2099-01-01T00:00:00.000Z', deleted: false,
      content: { ...fields, ocrText: null, createdAt: OLD, updatedAt: '2099-01-01T00:00:00.000Z', hasPhoto: false },
    }]);
    expect(applied.contents[0].observacao).toBe('minha nota');
  });

  it('na atualização do app, observações já existentes são marcadas para subir uma vez', () => {
    const withNote = db.saveDocument('', 'x', fields, null, 'nota antiga');
    const without = db.saveDocument('', 'x', fields);
    const raw = rawDb(profile);
    raw.runSync('UPDATE documents SET contentDirty = 0, updatedAt = ? WHERE id IN (?, ?)', OLD, withNote, without);
    raw.execSync('PRAGMA user_version = 2');
    db.initDatabase();
    expect(db.getDocumentById(withNote)).toMatchObject({ contentDirty: 1, updatedAt: '2020-01-01T00:00:00.001Z' });
    expect(db.getDocumentById(without)).toMatchObject({ contentDirty: 0, updatedAt: OLD });
    db.initDatabase(); // não repete
    expect(db.getDocumentById(withNote)!.updatedAt).toBe('2020-01-01T00:00:00.001Z');
  });

  it('banco parado na versão 1 abre e mantém as contas', () => {
    const old = newProfile('Antigo');
    const raw = rawDb(old);
    raw.execSync(`CREATE TABLE documents (id TEXT PRIMARY KEY NOT NULL, imageUri TEXT NOT NULL, documentType TEXT NOT NULL, issuer TEXT,
      referenceMonth TEXT, cnpj TEXT, cpf TEXT, totalAmountCents INTEGER, dueDate TEXT, boletoLine TEXT, ocrText TEXT, pixKey TEXT,
      isPaid INTEGER DEFAULT 0, paymentDate TEXT, createdAt TEXT NOT NULL);
      INSERT INTO documents (id, imageUri, documentType, issuer, createdAt) VALUES ('velha', '', 'BOLETO', 'ENEL', '${OLD}');
      PRAGMA user_version = 1;`);
    expect(db.loadSyncSnapshot(old).documents).toMatchObject([{ id: 'velha', issuer: 'ENEL', contentDirty: true }]);
    expect(db.countProfileDocuments(old).total).toBe(1);
  });
});
