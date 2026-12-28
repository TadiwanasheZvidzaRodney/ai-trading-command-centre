import Link from 'next/link';
import styles from './strategy-lab/lab.module.css';

export function BacktestTabs({ active }: { active: 'candles' | 'lab' }) {
  return (
    <nav className={styles.tabs} aria-label="Backtest workspace">
      <Link href="/backtests" aria-current={active === 'candles' ? 'page' : undefined}>
        Candle backtests
      </Link>
      <Link href="/backtests/strategy-lab" aria-current={active === 'lab' ? 'page' : undefined}>
        Strategy Lab
      </Link>
    </nav>
  );
}
