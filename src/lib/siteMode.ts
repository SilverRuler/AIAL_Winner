import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

export type WinSiteMode = 'dev' | 'normal' | 'unknown';

// 12-05: 도메인 이전(silverruler.xyz → silverruler.cloud). 두 도메인 설정을 함께 전환한다.
//  - 앞쪽(cloud)이 기준. xyz 파일이 사라지면(만료 후 정리) 자동으로 건너뜀.
const SITES = ['win.silverruler.cloud', 'win.silverruler.xyz'].map((n) => ({
  active: `/etc/nginx/sites-available/${n}`,
  maint: `/etc/nginx/sites-available/${n}.maint`,
  prod: `/etc/nginx/sites-available/${n}.prod`,
}));
const ACTIVE_CONF = SITES.find((x) => fs.existsSync(x.active))?.active || SITES[0].active;

export function getWinSiteMode(): WinSiteMode {
  try {
    if (!fs.existsSync(ACTIVE_CONF)) return 'unknown';
    const content = fs.readFileSync(ACTIVE_CONF, 'utf8');
    if (content.includes('/var/www/win-maintenance')) {
      return 'dev';
    }
    return 'normal';
  } catch {
    return 'unknown';
  }
}

export function switchWinSiteMode(target: 'dev' | 'normal'): {
  ok: boolean;
  mode: WinSiteMode;
  message: string;
} {
  const targets = SITES.filter((x) => fs.existsSync(x.active));
  const missing = targets.find((x) => !fs.existsSync(target === 'dev' ? x.maint : x.prod));
  if (!targets.length || missing) {
    return {
      ok: false,
      mode: getWinSiteMode(),
      message: `Nginx 템플릿 파일(${missing ? (target === 'dev' ? missing.maint : missing.prod) : SITES[0].active})을 찾을 수 없습니다.`,
    };
  }

  const prev: { path: string; content: string }[] = [];
  try {
    for (const x of targets) {
      prev.push({ path: x.active, content: fs.readFileSync(x.active, 'utf8') });
      fs.writeFileSync(x.active, fs.readFileSync(target === 'dev' ? x.maint : x.prod, 'utf8'), 'utf8');
    }

    // Nginx 문법 검증 (실패 시 즉시 롤백)
    execFileSync('/usr/sbin/nginx', ['-t'], { stdio: 'pipe', timeout: 10_000 });

    // 무중단 Nginx reload
    try {
      execFileSync('/usr/bin/systemctl', ['reload', 'nginx'], { stdio: 'pipe', timeout: 10_000 });
    } catch {
      execFileSync('/usr/sbin/nginx', ['-s', 'reload'], { stdio: 'pipe', timeout: 10_000 });
    }

    return {
      ok: true,
      mode: target,
      message:
        target === 'dev'
          ? 'win.silverruler.cloud가 개발 모드(점검중 페이지)로 전환되었습니다.'
          : 'win.silverruler.cloud가 일반 모드(정상 서비스)로 복귀되었습니다.',
    };
  } catch (err: any) {
    // 오류 시 이전 설정 복구
    for (const x of prev) {
      try {
        fs.writeFileSync(x.path, x.content, 'utf8');
      } catch {}
    }
    return {
      ok: false,
      mode: getWinSiteMode(),
      message: `Nginx 전환 실패 (롤백됨): ${err?.stderr?.toString?.() || err?.message || '알 수 없는 오류'}`,
    };
  }
}
