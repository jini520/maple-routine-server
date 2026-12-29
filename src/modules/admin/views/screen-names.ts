/**
 * 앱 라우트 이름 → 그 화면 머리 줄의 제목. 사용 로그 화면이 라우트 이름 위에 크게 보인다.
 *
 * 표에 없는 이름은 라우트 이름만 보인다. 앱이 화면을 더해도 서버를 먼저 배포하지 않아도 된다. 대신 앱에 화면 · 동작 · 튜토리얼을
 * 더하면 이 파일에도 한글 이름을 더해야 한다.
 * 머리 줄 제목이 없거나 내용마다 바뀌는 화면(로그인 · 캐릭터 선택 · MVP 등급 둘 · 기록 시작일 · 계정 설정 · 공지 상세 · 소식)과 제목이
 * 같은 MASPI 둘은 따로 정한 이름이다.
 */
export const SCREEN_NAMES: Readonly<Record<string, string>> = {
  Today: 'today',
  Content: '컨텐츠 스케줄러',
  Boss: '보스 스케줄러',
  Appointments: '파티 스케줄',
  PartyTime: '파티 시간 정하기',
  Profit: '보스 수입',
  Cashbook: '가계부',
  TradeHistory: '거래 내역',
  Stats: '통계',
  Inventory: '인벤토리',
  Utility: '유틸리티',
  Settings: '더보기',
  SignIn: '로그인',
  CharacterSetup: '캐릭터 선택',
  MvpGradePick: 'MVP 등급 고르기',
  MvpGradeConfirm: 'MVP 등급 확인',
  DataStartDate: '기록 시작일',
  ContentManage: '컨텐츠 관리',
  DropHistory: '히스토리',
  DropPrice: '아이템 가격 입력',
  SettingsReleaseNotes: '개발 노트',
  SettingsAbout: '앱 정보 및 계정',
  UtilityMaspi: 'MASPI 목록',
  UtilityMaspiItem: 'MASPI 상세',
  UtilityItemSplit: '판매 분배금 계산기',
  UtilityBossProfitCalculator: '주간 보스 수입 계산기',
  UtilityBossProfitCalculatorRecords: '계산 기록',
  SettingsCharacters: '캐릭터 관리',
  SettingsAccounts: '계정 관리',
  SettingsAccountDetail: '계정 설정',
  BossManage: '보스 관리',
  SettingsTheme: '테마',
  SettingsTextSize: '글자 크기',
  SettingsBarOrder: '하단 탭 순서',
  SettingsNotices: '소식',
  SettingsNoticeAlerts: '알림 설정',
  SettingsMvpGrade: 'MVP 등급',
  SettingsMvpGradeHistory: 'MVP 등급 이력',
  AppSettings: '설정',
  SettingsNoticeDetail: '공지 상세',
}

/** 앱이 세는 동작 이름 → 지표 칸의 이름. 표에 없는 동작은 보낸 이름 그대로 보인다. */
export const ACTION_NAMES: Readonly<Record<string, string>> = {
  'drop-save': '드롭 저장',
  'cashbook-add': '가계부 기록',
}

/** 튜토리얼 → 앱의 `튜토리얼 다시 보기` 목록에 적힌 이름. 차례도 그 목록과 같고, 튜토리얼 표가 이 차례로 줄을 놓는다. */
export const TUTORIAL_NAMES: Readonly<Record<string, string>> = {
  today: 'today',
  'boss-manage': '보스 관리',
  'boss-profit': '보스 수입',
  calculator: '주간 보스 수입 계산기',
  'party-schedule': '파티 스케줄',
  'hunt-income': '사냥 수입',
  accounts: '계정 관리',
}
