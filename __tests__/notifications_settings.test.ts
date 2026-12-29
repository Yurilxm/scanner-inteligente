import * as Notifications from 'expo-notifications';
import { scheduleDueDateReminder } from '../src/utils/notifications';
import { appSetting } from '../src/utils/perfil';

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  scheduleNotificationAsync: jest.fn(),
  SchedulableTriggerInputTypes: { DATE: 'date' },
}));

jest.mock('../src/db/database', () => ({
  getCurrentProfile: jest.fn(() => 'yuri'),
}));

// Lembretes usam os ajustes do app (perfil único), não os da gaveta
jest.mock('../src/utils/perfil', () => ({ appSetting: jest.fn() }));

// Mock Date.now para testes determinísticos
const MOCK_NOW = new Date('2026-12-01T12:00:00.000Z').getTime(); // 1 dez 2026
const originalDateNow = Date.now;

beforeAll(() => {
  Date.now = jest.fn(() => MOCK_NOW);
});

afterAll(() => {
  Date.now = originalDateNow;
});

describe('QA Senior - Configuracoes de Notificacao', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('deve agendar UMA notificacao antecipada e a do dia se a frequencia for "once"', async () => {
    (appSetting as jest.Mock).mockImplementation((key: string) => {
      if (key === 'notification_days_before') return '5';
      if (key === 'notification_frequency') return 'once';
      return key === 'notifications_enabled' ? 'true' : '';
    });

    // Vencimento no futuro (10 dez 2026), mock now = 1 dez 2026
    // daysBefore=5 => reminder em 5 dez e no próprio dia 10
    await scheduleDueDateReminder('123', 'ENEL', '2026-12-10');

    expect((Notifications.scheduleNotificationAsync as jest.Mock).mock.calls.map(c => c[0].trigger.date.getDate())).toEqual([5, 10]);
    // O perfil vai junto, para a tela de lembretes separar os perfis
    expect((Notifications.scheduleNotificationAsync as jest.Mock).mock.calls[0][0].content.data).toEqual({ docId: '123', profile: 'yuri' });
  });

  it('deve agendar MULTIPLAS notificacoes se a frequencia for "daily"', async () => {
    (appSetting as jest.Mock).mockImplementation((key: string) => {
      if (key === 'notification_days_before') return '3';
      if (key === 'notification_frequency') return 'daily';
      return key === 'notifications_enabled' ? 'true' : '';
    });

    // Vencimento 10 dez, mock now = 1 dez, daysBefore=3 => dias 7, 8, 9 e no próprio dia 10
    await scheduleDueDateReminder('123', 'ENEL', '2026-12-10');

    expect((Notifications.scheduleNotificationAsync as jest.Mock).mock.calls.map(c => c[0].trigger.date.getDate())).toEqual([7, 8, 9, 10]);
  });

  it('deve ignorar notificacoes para datas que ja passaram', async () => {
    (appSetting as jest.Mock).mockImplementation((key: string) => {
      if (key === 'notification_days_before') return '5';
      if (key === 'notification_frequency') return 'once';
      return key === 'notifications_enabled' ? 'true' : '';
    });

    // Vencimento no passado
    await scheduleDueDateReminder('123', 'ENEL', '2020-01-01');

    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  });
});
