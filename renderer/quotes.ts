import type { LocaleCode } from '../contracts';

export interface DailyQuote {
  id: string;
  zh: string;
  zhAuthor: string;
  en: string;
  enAuthor: string;
}

const LONG_TERM_QUOTES: DailyQuote[] = [
  {
    id: 'q-01',
    zh: '做对的事情，比把事情做对更重要。',
    zhAuthor: '彼得·德鲁克',
    en: 'Doing the right thing is more important than doing things right.',
    enAuthor: 'Peter Drucker',
  },
  {
    id: 'q-02',
    zh: '不要用战术上的勤奋，掩盖战略上的懒惰。',
    zhAuthor: '雷军',
    en: 'Never mask strategic laziness with tactical busyness.',
    enAuthor: 'Lei Jun',
  },
  {
    id: 'q-03',
    zh: '慢即是顺，顺即是快。',
    zhAuthor: '长期主义箴言',
    en: 'Slow is smooth, and smooth is fast.',
    enAuthor: 'Proverb',
  },
  {
    id: 'q-04',
    zh: '复利是世界第八大奇迹，关键在于不中断。',
    zhAuthor: '查理·芒格',
    en: 'The first rule of compounding: never interrupt it unnecessarily.',
    enAuthor: 'Charlie Munger',
  },
  {
    id: 'q-05',
    zh: '人们高估了一年能做的，低估了十年能成的。',
    zhAuthor: '比尔·盖茨',
    en: 'We overestimate a year and underestimate a decade.',
    enAuthor: 'Bill Gates',
  },
  {
    id: 'q-06',
    zh: '知而不行，只是未知。',
    zhAuthor: '王阳明',
    en: 'To know and not to act is not yet to know.',
    enAuthor: 'Wang Yangming',
  },
  {
    id: 'q-07',
    zh: '少即是多，专注少数决定全局的事。',
    zhAuthor: '格雷格·麦吉沃恩',
    en: 'Less, but better — focus on the vital few.',
    enAuthor: 'Greg McKeown',
  },
  {
    id: 'q-08',
    zh: '重要的事很少紧急，紧急的事很少重要。',
    zhAuthor: '艾森豪威尔',
    en: 'What is important is seldom urgent.',
    enAuthor: 'Dwight D. Eisenhower',
  },
  {
    id: 'q-09',
    zh: '每天进步百分之一，一年后便是三十七倍。',
    zhAuthor: '詹姆斯·克利尔',
    en: '1% better every day compounds into mastery.',
    enAuthor: 'James Clear',
  },
  {
    id: 'q-10',
    zh: '判断力比努力更稀缺，先想清方向再出发。',
    zhAuthor: '纳瓦尔',
    en: 'Direction matters far more than speed.',
    enAuthor: 'Naval Ravikant',
  },
  {
    id: 'q-11',
    zh: '清晰地定义问题，问题就已经解决了一半。',
    zhAuthor: '查尔斯·凯特林',
    en: 'A problem well stated is a problem half solved.',
    enAuthor: 'Charles Kettering',
  },
  {
    id: 'q-12',
    zh: '长期来看，好系统总能战胜一时意志力。',
    zhAuthor: '詹姆斯·克利尔',
    en: 'You do not rise to your goals; you fall to your systems.',
    enAuthor: 'James Clear',
  },
  {
    id: 'q-13',
    zh: '停止做错的事，本身就是最大的进步。',
    zhAuthor: '段永平',
    en: 'Stop doing what is wrong — that alone moves you forward.',
    enAuthor: 'Duan Yongping',
  },
  {
    id: 'q-14',
    zh: '反过来想，总是反过来想。',
    zhAuthor: '查理·芒格',
    en: 'Invert, always invert.',
    enAuthor: 'Charlie Munger',
  },
  {
    id: 'q-15',
    zh: '凡事留痕，经验才不会随时间蒸发。',
    zhAuthor: 'OneArk 笔记',
    en: 'Write down your reasons, or experience fades away.',
    enAuthor: 'OneArk',
  },
  {
    id: 'q-16',
    zh: '真正的护城河，来自持续积累的可复用判断。',
    zhAuthor: '长期主义箴言',
    en: 'Your real moat is compounded, reusable judgment.',
    enAuthor: 'Proverb',
  },
  {
    id: 'q-17',
    zh: '没有航向的船，任何风都不是顺风。',
    zhAuthor: '塞涅卡',
    en: 'If one does not know to which port one sails, no wind is favorable.',
    enAuthor: 'Seneca',
  },
  {
    id: 'q-18',
    zh: '先完成最小闭环，再迭代到卓越。',
    zhAuthor: '工程箴言',
    en: 'Close the smallest loop first, then iterate to excellence.',
    enAuthor: 'Engineering Maxim',
  },
  {
    id: 'q-19',
    zh: '把时间花在会随岁月增值的资产上。',
    zhAuthor: '纳瓦尔',
    en: 'Spend time on assets that appreciate with time.',
    enAuthor: 'Naval Ravikant',
  },
  {
    id: 'q-20',
    zh: '决定你高度的，不是顺境的爆发，而是日常的基准线。',
    zhAuthor: '长期主义箴言',
    en: 'Your baseline habits define your ceiling.',
    enAuthor: 'Proverb',
  },
];

function daySeed(date = new Date()): number {
  const y = date.getFullYear();
  const m = date.getMonth() + 1;
  const d = date.getDate();
  return y * 10000 + m * 100 + d;
}

export function getDailyQuote(
  locale: LocaleCode,
  offset = 0,
  date = new Date(),
): { text: string; author: string; id: string } {
  const baseIdx = daySeed(date) % LONG_TERM_QUOTES.length;
  const idx = (baseIdx + offset % LONG_TERM_QUOTES.length + LONG_TERM_QUOTES.length) % LONG_TERM_QUOTES.length;
  const item = LONG_TERM_QUOTES[idx];
  return locale === 'en-US'
    ? { id: item.id, text: item.en, author: item.enAuthor }
    : { id: item.id, text: item.zh, author: item.zhAuthor };
}
