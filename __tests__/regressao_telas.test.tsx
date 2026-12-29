// Achados críticos da auditoria nas telas (revisão, conta e aviso de notificações)
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import ContaScreen from '../src/app/conta';
import RevisaoScreen from '../src/app/revisao';
import { NotificationNotice } from '../src/components/NotificationNotice';
import * as db from '../src/db/database';
import { createProfile, setActiveProfileId, setAppSetting } from '../src/db/profiles';
import { extractDocumentData } from '../src/utils/ocr';
import { backfillReminders, refreshAllReminders } from '../src/utils/notifications';

const mockParams: { editId?: string } = {};
const mockDeleted: string[] = [];
let mockStatusCalls = 0;
let mockDocument: Record<string, unknown> = {};

jest.mock('expo-sqlite', () => jest.requireActual('../test-utils/nodeSqlite'));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
}));
jest.mock('expo-linking', () => ({ openSettings: jest.fn(async () => undefined) }));
jest.mock('expo-file-system', () => ({
  File: function File(uri: string) { return { exists: true, delete: () => { mockDeleted.push(uri); } }; },
}));
jest.mock('../src/components/ScannerBackground', () => ({ ScannerBackground: () => null }));
jest.mock('../src/components/RadarLoader', () => ({ RadarLoader: () => null }));
jest.mock('../src/components/ZoomableImage', () => ({ ZoomableImage: () => null }));
jest.mock('../src/components/CustomModal', () => ({ CustomModal: () => null }));
jest.mock('../src/components/ReclassifyModal', () => ({ ReclassifyModal: () => null }));
jest.mock('../src/sync/schedule', () => ({ scheduleActiveSync: jest.fn() }));
jest.mock('../src/utils/ocr', () => ({ extractDocumentData: jest.fn(async () => { throw new Error('OCR falhou'); }) }));
jest.mock('../src/context/DocumentContext', () => ({ useDocument: () => mockDocument }));
jest.mock('../src/sync/loadAccount', () => ({
  AppUpdateRequired: class extends Error {},
  loadAccount: async () => ({
    getAccountStatus: async () => {
      mockStatusCalls += 1;
      return { kind: 'signed-in', userId: 'u', email: 'e', identity: 'ready' }; // objeto novo a cada consulta
    },
  }),
}));

const permission = Notifications.getPermissionsAsync as jest.Mock;
const schedule = Notifications.scheduleNotificationAsync as jest.Mock;
const fields = { documentType: 'BOLETO' as const, issuer: 'CORRIGIDO', referenceMonth: '01/2099', cnpj: null, cpf: null, totalAmountCents: 12345, dueDate: '2099-01-31', boletoLine: '123', pixKey: 'chave' };

async function settle(times = 10) {
  for (let i = 0; i < times; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
}

let profile: string;
beforeAll(() => {
  profile = createProfile({ name: 'Teste', color: '#000', icon: 'account' });
  setActiveProfileId(profile);
  db.changeProfile(profile);
  db.initDatabase();
});

beforeEach(() => {
  jest.clearAllMocks();
  mockDeleted.length = 0;
  mockStatusCalls = 0;
  delete mockParams.editId;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

async function openEdit(paid = false) {
  const id = db.saveDocument('file:///salva.jpg', 'texto', fields, '2026-12-01', 'nota');
  if (!paid) db.togglePaidStatus(id, 1);
  mockParams.editId = id;
  mockDocument = { imageUri: 'file:///salva.jpg', ocrText: 'texto', fields, setOcrText: jest.fn(), setFields: jest.fn(), reset: jest.fn() };
  await render(<RevisaoScreen />);
  await settle();
  return id;
}

describe('Editar conta escaneada', () => {
  it('C1: não refaz o OCR e salvar sem mexer mantém tudo', async () => {
    const id = await openEdit(true);
    const before = db.getDocumentById(id);
    expect(extractDocumentData).not.toHaveBeenCalled();
    await act(async () => { await fireEvent.press(screen.getByText('Salvar Documento')); });
    await settle();
    expect(db.getDocumentById(id)).toMatchObject({ ...fields, observacao: 'nota', isPaid: 1, paymentDate: '2026-12-01', paymentUpdatedAt: before!.paymentUpdatedAt });
  });

  it('C1: grava só o que a pessoa mudou', async () => {
    const id = await openEdit();
    await act(async () => { await fireEvent.changeText(screen.getByDisplayValue('CORRIGIDO'), 'OUTRO NOME'); });
    await act(async () => { await fireEvent.press(screen.getByText('Salvar Documento')); });
    await settle();
    expect(db.getDocumentById(id)).toMatchObject({ ...fields, issuer: 'OUTRO NOME' });
  });

  it('C3: salvar a edição de uma conta desmarcada não a marca como paga', async () => {
    const id = await openEdit();
    await act(async () => { await fireEvent.press(screen.getByText('Salvar Documento')); });
    await settle();
    expect(db.getDocumentById(id)).toMatchObject({ isPaid: 0, paymentDate: '2026-12-01' });
  });

  it('C2: cancelar a edição não apaga a foto da conta', async () => {
    await openEdit();
    await act(async () => { await fireEvent.press(screen.getByText('Cancelar')); });
    expect(mockDeleted).toEqual([]);
    expect(router.back).toHaveBeenCalled();
  });

  it('descartar um documento novo continua apagando a foto que não foi salva', async () => {
    mockDocument = { imageUri: 'file:///nova.jpg', ocrText: null, fields: null, setOcrText: jest.fn(), setFields: jest.fn(), reset: jest.fn() };
    await render(<RevisaoScreen />);
    await settle();
    await act(async () => { await fireEvent.press(screen.getByText('Descartar')); });
    expect(mockDeleted).toEqual(['file:///nova.jpg']);
  });
});

it('C4: a tela Conta parada consulta o status uma vez só', async () => {
  await render(<ContaScreen />);
  await settle(20);
  expect(mockStatusCalls).toBe(1);
});

describe('C6: avisos de vencimento', () => {
  it('mostra o bloqueio, pede a permissão e some depois de permitir', async () => {
    permission.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
    db.saveDocument('', '', { ...fields, issuer: 'PENDENTE' });
    await render(<NotificationNotice onlyWithBills />);
    await settle();
    (Notifications.requestPermissionsAsync as jest.Mock).mockImplementationOnce(async () => {
      permission.mockResolvedValue({ status: 'granted' });
      return { status: 'granted' };
    });
    await act(async () => { await fireEvent.press(screen.getByText('Permitir')); });
    await settle();
    expect(screen.queryByText('Permitir')).toBeNull();
    expect(schedule).toHaveBeenCalled(); // e agenda as contas que já estavam aqui
  });

  it('negada de vez, abre as configurações do Android', async () => {
    permission.mockResolvedValue({ status: 'denied', canAskAgain: false });
    await render(<NotificationNotice />);
    await settle();
    await act(async () => { await fireEvent.press(screen.getByText('Permitir')); });
    await settle();
    expect(Linking.openSettings).toHaveBeenCalled();
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('refazer os lembretes pula paga e vencida, e não duplica o mesmo aviso', async () => {
    const pending = db.saveDocument('', '', { ...fields, issuer: 'A VENCER' });
    const paid = db.saveDocument('', '', fields, '2026-12-01');
    const late = db.saveDocument('', '', { ...fields, dueDate: '2020-01-01' });
    await refreshAllReminders();
    const first = schedule.mock.calls.filter(c => c[0].content.data.docId === pending).map(c => c[0].identifier);
    expect(first).toHaveLength(2); // dias antes e no dia do vencimento
    const ids = schedule.mock.calls.map(c => c[0].content.data.docId);
    expect(ids).not.toContain(paid);
    expect(ids).not.toContain(late);
    schedule.mockClear();
    await refreshAllReminders();
    expect(schedule.mock.calls.filter(c => c[0].content.data.docId === pending).map(c => c[0].identifier)).toEqual(first);
  });

  it('com os avisos desligados nas configurações, só cancela', async () => {
    const id = db.saveDocument('', '', fields);
    (Notifications.getAllScheduledNotificationsAsync as jest.Mock).mockResolvedValue([{ identifier: 'antigo', content: { data: { docId: id, profile } } }]);
    setAppSetting('notifications_enabled', 'false');
    await refreshAllReminders();
    setAppSetting('notifications_enabled', 'true');
    expect(Notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith('antigo');
    expect(schedule).not.toHaveBeenCalled();
  });

  it('a recuperação das contas antigas roda uma vez por celular', async () => {
    await backfillReminders();
    expect(schedule).toHaveBeenCalled();
    schedule.mockClear();
    await backfillReminders();
    expect(schedule).not.toHaveBeenCalled();
  });
});
