// Segunda leva nas telas: vencidas, copiar código/Pix, boleto repetido e excluir gaveta
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import BibliotecaScreen from '../src/app/biblioteca';
import DetalhesScreen from '../src/app/detalhes';
import GavetasScreen from '../src/app/perfis';
import EditarGavetaScreen from '../src/app/perfil';
import RevisaoScreen from '../src/app/revisao';
import { DueNotice } from '../src/components/DueNotice';
import { GavetaPending } from '../src/components/GavetaPending';
import * as db from '../src/db/database';
import { createProfile, setActiveProfileId } from '../src/db/profiles';
import { scheduleActiveSync } from '../src/sync/schedule';
import { offsetDateISO } from '../src/utils/format';

const mockParams: { id?: string; editId?: string } = {};
let mockDocument: Record<string, unknown> = {};
let mockExtracted: Record<string, unknown> = {};
const mockDeleted: string[] = [];

jest.mock('expo-sqlite', () => jest.requireActual('../test-utils/nodeSqlite'));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => mockParams,
  useNavigation: () => ({ addListener: () => () => undefined }),
  useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn(), MediaTypeOptions: { Images: 'Images' } }));
jest.mock('expo-file-system', () => ({
  File: function File(uri: string) { return { exists: true, delete: () => { mockDeleted.push(uri); } }; },
}));
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///docs/', cacheDirectory: 'file:///cache/', copyAsync: jest.fn(async () => undefined),
  makeDirectoryAsync: jest.fn(async () => undefined), getInfoAsync: jest.fn(async () => ({ exists: true })), deleteAsync: jest.fn(async () => undefined),
}));
jest.mock('../src/components/ScannerBackground', () => ({ ScannerBackground: () => null }));
jest.mock('../src/components/RadarLoader', () => ({ RadarLoader: () => null }));
jest.mock('../src/components/ZoomableImage', () => ({ ZoomableImage: () => null }));
jest.mock('../src/components/ReclassifyModal', () => ({ ReclassifyModal: () => null }));
jest.mock('../src/components/MembersModal', () => ({ MembersModal: () => null }));
jest.mock('../src/components/CustomToast', () => ({ CustomToast: () => null }));
jest.mock('../src/sync/schedule', () => ({ scheduleActiveSync: jest.fn(), scheduleAllSync: jest.fn() }));
jest.mock('../src/sync/engine', () => ({ syncActiveProfile: async () => undefined, syncAllProfiles: async () => undefined, syncProfile: async () => undefined }));
jest.mock('../src/utils/ocr', () => ({ extractDocumentData: jest.fn(async () => ({ text: 'x', blocks: [] })) }));
jest.mock('../src/utils/extractor', () => ({ extractFields: jest.fn(async () => mockExtracted) }));
jest.mock('../src/context/DocumentContext', () => ({ useDocument: () => mockDocument }));

const LINE = '8'.repeat(48);
const boleto = (over = {}) => ({ documentType: 'BOLETO' as const, issuer: 'ENEL', referenceMonth: null, cnpj: null, cpf: null, totalAmountCents: 100, dueDate: offsetDateISO(-3), boletoLine: LINE, pixKey: 'chave-pix', ...over });
const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); }); };
const press = async (target: Parameters<typeof fireEvent.press>[0]) => { await act(async () => { await fireEvent.press(target); }); await settle(); };

let casa: string;
beforeAll(() => {
  casa = createProfile({ name: 'Casa', color: '#000', icon: 'home' });
  setActiveProfileId(casa);
  db.changeProfile(casa);
  db.initDatabase();
});
beforeEach(() => {
  jest.clearAllMocks();
  db.clearAllData();
  mockDeleted.length = 0;
  delete mockParams.id;
  delete mockParams.editId;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('conta vencida aparece em destaque', () => {
  it('início, biblioteca, gavetas, pendentes e detalhes, também em gaveta só do celular', async () => {
    mockParams.id = db.saveDocument('', '', boleto());
    const home = await render(<DueNotice />);
    await press(screen.getByText('1 conta vencida'));
    expect(router.push).toHaveBeenCalledWith('/biblioteca');
    await home.unmount();

    const list = await render(<BibliotecaScreen />);
    await settle();
    expect(screen.getByText(/1\s+vencida/)).toBeTruthy();
    await press(screen.getAllByText('ENEL')[0]);
    expect(screen.getByText('Vencida há 3 dias')).toBeTruthy();
    await list.unmount();

    const gavetas = await render(<GavetasScreen />);
    await settle();
    expect(screen.getByText('1 conta vencida')).toBeTruthy();
    await gavetas.unmount();

    const pending = await render(<GavetaPending />);
    expect(screen.getByText(/Casa · Vencida há 3 dias/)).toBeTruthy();
    await pending.unmount();

    await render(<DetalhesScreen />);
    expect(screen.getByText('VENCIDA')).toBeTruthy();
  });

  it('em dia, a tela inicial não mostra nada', async () => {
    db.saveDocument('', '', boleto({ dueDate: offsetDateISO(5) }));
    await render(<DueNotice />);
    expect(screen.queryByText(/vencida/)).toBeNull();
  });
});

describe('Detalhes', () => {
  it('copia o código do boleto só com números, e a chave Pix', async () => {
    mockParams.id = db.saveDocument('', '', boleto({ boletoLine: `${LINE.slice(0, 12)} ${LINE.slice(12)}` }));
    await render(<DetalhesScreen />);
    await press(screen.getByText('Copiar código'));
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith(LINE);
    await press(screen.getByText('Copiar Pix'));
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith('chave-pix');
  });

  it('trocar a foto guarda a nova, apaga a antiga e sincroniza; cancelar não muda nada', async () => {
    const id = mockParams.id = db.saveDocument('file:///velha.jpg', '', boleto());
    const pick = ImagePicker.launchImageLibraryAsync as jest.Mock;
    await render(<DetalhesScreen />);
    pick.mockResolvedValueOnce({ canceled: true });
    await press(screen.getByText('Trocar Foto'));
    expect(db.getDocumentById(id)!.imageUri).toBe('file:///velha.jpg');
    pick.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///galeria.jpg' }] });
    await press(screen.getByText('Trocar Foto'));
    expect(db.getDocumentById(id)!.imageUri).toContain('file:///docs/fotos/');
    expect(mockDeleted).toEqual(['file:///velha.jpg']);
    expect(scheduleActiveSync).toHaveBeenCalled();
  });
});

describe('Boleto repetido na revisão', () => {
  const scan = async () => {
    mockExtracted = boleto();
    mockDocument = { imageUri: 'file:///novo.jpg', ocrText: 'x', fields: mockExtracted, setOcrText: jest.fn(), setFields: jest.fn(), reset: jest.fn() };
    await render(<RevisaoScreen />);
    await settle();
    await press(screen.getByText('Salvar Documento'));
  };

  it('avisa antes de salvar, e só salva se a pessoa confirmar', async () => {
    db.saveDocument('', '', boleto());
    await scan();
    expect(screen.getByText('Boleto repetido')).toBeTruthy();
    expect(screen.getByText(/gaveta "Casa": ENEL/)).toBeTruthy();
    expect(db.getDocuments()).toHaveLength(1);
    await press(screen.getByText('Salvar mesmo assim'));
    expect(db.getDocuments()).toHaveLength(2);
  });

  it('boleto novo salva direto', async () => {
    await scan();
    expect(screen.queryByText('Boleto repetido')).toBeNull();
    expect(db.getDocuments()).toHaveLength(1);
  });
});

it('excluir gaveta: sem autocorretor no nome', async () => {
  createProfile({ name: 'Outra', color: '#000', icon: 'home' });
  mockParams.id = casa;
  await render(<EditarGavetaScreen />);
  await settle();
  await press(screen.getAllByText(/excluir/i)[0]);
  const field = screen.getByLabelText('Nome da gaveta para confirmar a exclusão');
  expect(field.props).toMatchObject({ autoCorrect: false, spellCheck: false, autoComplete: 'off' });
});
