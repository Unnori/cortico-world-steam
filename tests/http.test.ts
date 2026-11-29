import { afterEach, describe, expect, it } from 'vitest';
import { currentProxy, isSocksProxy, normalizeProxy, proxyRevision, resetProxyCache, setProxy } from '../src/http.ts';

afterEach(() => {
  resetProxyCache();
});

describe('normalizeProxy', () => {
  it('补 http:// 与默认端口，并支持 socks5 与认证段', () => {
    expect(normalizeProxy('127.0.0.1:7897')).toBe('http://127.0.0.1:7897');
    expect(normalizeProxy('http://127.0.0.1:7897')).toBe('http://127.0.0.1:7897');
    expect(normalizeProxy('https://proxy.local')).toBe('https://proxy.local');
    expect(normalizeProxy('http://user:pass@127.0.0.1:7897')).toBe('http://user:pass@127.0.0.1:7897');
    expect(normalizeProxy('socks5://127.0.0.1:7897')).toBe('socks5://127.0.0.1:7897');
    expect(normalizeProxy('socks://127.0.0.1:1080')).toBe('socks5://127.0.0.1:1080');
    expect(isSocksProxy('socks5://127.0.0.1:7897')).toBe(true);
    expect(isSocksProxy('http://127.0.0.1:7897')).toBe(false);
  });

  it('空值与非 URL/不支持协议返回空串(当直连)', () => {
    expect(normalizeProxy('')).toBe('');
    expect(normalizeProxy('   ')).toBe('');
    expect(normalizeProxy('http://')).toBe('');
    expect(normalizeProxy('ftp://127.0.0.1:21')).toBe('');
  });
});

describe('setProxy / currentProxy', () => {
  it('direct / off / none 都表示直连', () => {
    for (const value of ['direct', 'OFF', 'none']) {
      setProxy(value);
      expect(currentProxy()).toBe('');
    }
  });

  it('填了地址就用地址', () => {
    setProxy('127.0.0.1:7897');
    expect(currentProxy()).toBe('http://127.0.0.1:7897');
  });

  it('空值回到 auto(不抛错,读不到系统代理就当直连)', () => {
    setProxy('');
    expect(typeof currentProxy()).toBe('string');
  });

  it('修改代理地址时 proxyRevision 递增以清掉上层 API 熔断', () => {
    setProxy('direct');
    const r1 = proxyRevision();
    setProxy('http://127.0.0.1:7897');
    const r2 = proxyRevision();
    expect(r2).toBeGreaterThan(r1);
    setProxy('http://127.0.0.1:7897');
    expect(proxyRevision()).toBe(r2);
  });
});
