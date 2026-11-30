'use client';

import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  X,
  CalendarCheck,
  Clock,
  Ticket,
  CheckCircle2,
  AlertCircle,
  Loader2,
  RefreshCw,
  History,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { MEMBERS } from '@/constants/members';
import { fireSafeConfetti } from '@/lib/confetti';

interface AttendanceModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface AttendanceRecord { member: string; kstTime: string; createdAt: number; }
interface AttendanceState {
  serverNow: number;
  kstDate: string;
  kstTime: string;
  activeWindow: 'daily' | null;
  activeWindowLabel: string | null;
  nextWindowLabel: string;
  rewardTickets: number;
  claimedMembers: string[];
  claimedRecords?: AttendanceRecord[];
  claimedMorning?: string[];
  claimedAfternoon?: string[];
}

function getLiveKstInfo(nowMs: number) {
  const kst = new Date(nowMs + 9 * 3600 * 1000);
  const hh = kst.getUTCHours();
  const mi = kst.getUTCMinutes();
  const ss = kst.getUTCSeconds();
  const timeStr = `${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  return { timeStr, activeWindow: 'daily' as const, activeWindowLabel: '일일 출석 (00:00~23:59)' };
}

export const AttendanceModal: React.FC<AttendanceModalProps> = ({ isOpen, onClose }) => {
  const [state, setState] = useState<AttendanceState | null>(null);
  const [clockOffset, setClockOffset] = useState<number>(0);
  const [tickNow, setTickNow] = useState<number>(() => Date.now());
  const [selectedMember, setSelectedMember] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isClaiming, setIsClaiming] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [historyMonth, setHistoryMonth] = useState('');
  const [historyByDate, setHistoryByDate] = useState<Record<string, Array<{ member: string; kstTime: string; createdAt: number }>>>({});
  const [historyLoading, setHistoryLoading] = useState(false);
  const [selectedHistoryDate, setSelectedHistoryDate] = useState('');

  const fetchState = useCallback(async () => {
    setIsLoading(true);
    try {
      const resp = await fetch(`/api/attendance?_t=${Date.now()}`, { cache: 'no-store' });
      const data = await resp.json();
      if (resp.ok && data.success) {
        setState(data);
        if (typeof data.serverNow === 'number') {
          setClockOffset(data.serverNow - Date.now());
        }
        if (data.kstDate) {
          const month = String(data.kstDate).slice(0, 7);
          setHistoryMonth((prev) => prev || month);
          setSelectedHistoryDate((prev) => prev || data.kstDate);
        }
      }
    } catch {
      // ignore
    } finally {
      setIsLoading(false);
    }
  }, []);

  const fetchHistory = useCallback(async (month: string) => {
    if (!month) return;
    setHistoryLoading(true);
    try {
      const resp = await fetch(`/api/attendance?history=1&month=${month}&_t=${Date.now()}`, { cache: 'no-store' });
      const data = await resp.json();
      if (resp.ok && data.success) setHistoryByDate(data.byDate || {});
    } catch {
      // ignore
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setFeedback(null);
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('aial_gacha_member') || '';
      if (saved && MEMBERS.some((m) => m.name === saved)) {
        setSelectedMember(saved);
      }
    }
    fetchState();
  }, [isOpen, fetchState]);

  useEffect(() => {
    if (!isOpen) return;
    const t = setInterval(() => setTickNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !showHistory || !historyMonth) return;
    fetchHistory(historyMonth);
  }, [isOpen, showHistory, historyMonth, fetchHistory]);

  const liveInfo = useMemo(() => getLiveKstInfo(tickNow + clockOffset), [tickNow, clockOffset]);

  const activeWindow = liveInfo.activeWindow;
  const activeClaimedList = state?.claimedMembers || state?.claimedMorning || [];
  const isSelectedAlreadyClaimed = Boolean(selectedMember && activeClaimedList.includes(selectedMember));
  const canClaim = Boolean(activeWindow && selectedMember && !isSelectedAlreadyClaimed && !isClaiming);

  const calendarCells = useMemo(() => {
    if (!historyMonth) return [] as Array<{ date: string; day: number } | null>;
    const [y, m] = historyMonth.split('-').map(Number);
    const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells: Array<{ date: string; day: number } | null> = [];
    for (let i = 0; i < firstDow; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
      const date = `${historyMonth}-${String(d).padStart(2, '0')}`;
      cells.push({ date, day: d });
    }
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [historyMonth]);

  const selectedHistoryRecords = selectedHistoryDate ? historyByDate[selectedHistoryDate] || [] : [];
  const selectedHistoryMembers = selectedHistoryRecords.map((r) => typeof r === 'string' ? r : r.member);

  const shiftMonth = useCallback((delta: number) => {
    setHistoryMonth((prev) => {
      const base = prev || String(state?.kstDate || '').slice(0, 7);
      if (!base) return prev;
      const [y, m] = base.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
      const next = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
      setSelectedHistoryDate('');
      return next;
    });
  }, [state?.kstDate]);

  const handleClaim = useCallback(async () => {
    if (!selectedMember) {
      setFeedback({ type: 'error', text: '보상을 받을 유저 닉네임을 먼저 선택해주세요.' });
      return;
    }
    setIsClaiming(true);
    setFeedback(null);
    try {
      const resp = await fetch('/api/attendance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ member: selectedMember }),
      });
      const data = await resp.json();
      if (resp.ok && data.success) {
        setFeedback({ type: 'success', text: data.message });
        if (typeof window !== 'undefined') {
          localStorage.setItem('aial_gacha_member', selectedMember);
        }
        setState((prev) =>
          prev
            ? {
                ...prev,
                claimedMembers: data.claimedMembers || data.claimedMorning || prev.claimedMembers,
                claimedRecords: data.claimedRecords || prev.claimedRecords,
                claimedMorning: data.claimedMorning || data.claimedMembers || prev.claimedMorning,
                claimedAfternoon: data.claimedAfternoon || [],
              }
            : prev
        );
        fireSafeConfetti({
          particleCount: 80,
          spread: 75,
          origin: { y: 0.6 },
        });
      } else {
        setFeedback({ type: 'error', text: data.message || '출석보상 수령에 실패했습니다.' });
        fetchState();
      }
    } catch {
      setFeedback({ type: 'error', text: '네트워크 오류가 발생했습니다.' });
    } finally {
      setIsClaiming(false);
    }
  }, [selectedMember, fetchState]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Enter') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (feedback?.type === 'success') {
          e.preventDefault();
          onClose();
        } else if (canClaim) {
          e.preventDefault();
          handleClaim();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose, canClaim, handleClaim, feedback]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-sm animate-fade-in"
      onClick={onClose}
    >
      <div
        className="bg-slate-900 border border-amber-500/45 w-full max-w-md rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 헤더 */}
        <div className="px-5 py-4 bg-gradient-to-r from-amber-950/70 via-slate-900 to-slate-900 border-b border-amber-500/30 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-amber-300">
              <CalendarCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-black text-white">일일 출석보상</h2>
              <p className="text-[11px] text-slate-400">
                매일 00:00~23:59 접속 시 가챠권 +3장! (하루 1회)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={fetchState}
              disabled={isLoading}
              className="p-2 rounded-xl text-slate-400 hover:text-amber-300 hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-50"
              title="새로고침"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
              aria-label="닫기"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 본문 */}
        <div className="p-5 overflow-y-auto space-y-4">
          {/* 현재 KST 시각 & 수령 가능 여부 배너 */}
          <div
            className={`p-3.5 rounded-2xl border space-y-1.5 ${
              activeWindow
                ? 'bg-emerald-500/15 border-emerald-400/50'
                : 'bg-slate-950/90 border-slate-800'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-black flex items-center gap-1.5">
                <Clock className={`w-3.5 h-3.5 ${activeWindow ? 'text-emerald-400' : 'text-amber-400'}`} />
                <span className={activeWindow ? 'text-emerald-300' : 'text-slate-200'}>
                  현재 시각 (KST)
                </span>
              </span>
              <span className="text-sm font-mono font-black text-white">{liveInfo.timeStr}</span>
            </div>

            <div className="text-xs font-black text-emerald-300 flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
              <span>
                {liveInfo.activeWindowLabel} 진행 중! 닉네임 선택 후 가챠권 +3장을 받으세요.
              </span>
            </div>
          </div>

          {/* 12인 유저 닉 선택 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-white">1. 보상을 받을 유저 닉네임 선택</span>
              <span className="text-[10px] text-slate-400">하루 1회 수령</span>
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
              {MEMBERS.map((m) => {
                const isSelected = selectedMember === m.name;
                const claimed = activeClaimedList.includes(m.name);

                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setSelectedMember(m.name);
                      setFeedback(null);
                    }}
                    className={`p-2 rounded-xl border text-center transition-all cursor-pointer relative ${
                      isSelected
                        ? 'bg-amber-500 text-slate-950 border-amber-300 shadow-md scale-[1.02]'
                        : claimed
                        ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                        : `${m.avatarBg} ${m.borderColor} hover:border-slate-500`
                    }`}
                  >
                    <div className="text-xs font-black truncate">{m.name}</div>
                    <div
                      className={`text-[9px] font-bold mt-0.5 ${
                        isSelected ? 'text-slate-900' : 'text-slate-400'
                      }`}
                    >
                      {claimed ? '✅ 수령완료' : '선택'}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 결과 피드백 */}
          {feedback && (
            <div
              className={`p-3 rounded-xl border text-xs font-bold flex items-start gap-2 ${
                feedback.type === 'success'
                  ? 'bg-emerald-500/15 border-emerald-400/50 text-emerald-200'
                  : 'bg-rose-500/15 border-rose-500/40 text-rose-200'
              }`}
            >
              {feedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          {/* 보상 받기 버튼 */}
          <button
            type="button"
            disabled={!canClaim}
            onClick={handleClaim}
            className="w-full py-3 rounded-2xl bg-gradient-to-r from-amber-400 via-orange-500 to-rose-500 hover:from-amber-300 hover:to-rose-400 text-slate-950 font-black text-sm shadow-lg shadow-amber-500/20 flex items-center justify-center gap-2 transition-all active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            {isClaiming ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>지급 중...</span>
              </>
            ) : !selectedMember ? (
              <>
                <Ticket className="w-4 h-4" />
                <span>위에서 유저 닉네임을 선택하세요</span>
              </>
            ) : isSelectedAlreadyClaimed ? (
              <>
                <CheckCircle2 className="w-4 h-4" />
                <span>{selectedMember}님 이미 오늘 출석 완료</span>
              </>
            ) : (
              <>
                <Ticket className="w-4 h-4" />
                <span>🎁 {selectedMember}님 보상 받기 (가챠권 +3장)</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            className="w-full py-2.5 rounded-2xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-slate-100 font-black text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <History className="w-4 h-4 text-amber-300" />
            <span>{showHistory ? '보상 기록 닫기' : '보상 기록 확인'}</span>
          </button>

          {showHistory && (
            <div className="p-3 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <button type="button" onClick={() => shiftMonth(-1)} className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300 cursor-pointer"><ChevronLeft className="w-4 h-4" /></button>
                <div className="text-sm font-black text-white">{historyMonth}</div>
                <button type="button" onClick={() => shiftMonth(1)} className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300 cursor-pointer"><ChevronRight className="w-4 h-4" /></button>
              </div>
              <div className="grid grid-cols-7 gap-1 text-[10px] text-slate-500 font-bold text-center">
                {['일','월','화','수','목','금','토'].map((d) => <div key={d} className="py-1">{d}</div>)}
              </div>
              <div className="grid grid-cols-7 gap-1">
                {calendarCells.map((cell, i) => {
                  if (!cell) return <div key={`e-${i}`} className="h-10 rounded-lg" />;
                  const members = historyByDate[cell.date] || [];
                  const isSelected = selectedHistoryDate === cell.date;
                  const isToday = state?.kstDate === cell.date;
                  return (
                    <button
                      key={cell.date}
                      type="button"
                      onClick={() => setSelectedHistoryDate(cell.date)}
                      className={`h-10 rounded-lg border text-[11px] font-bold transition-colors cursor-pointer relative ${
                        isSelected ? 'bg-amber-500/20 border-amber-400 text-amber-100' : 'bg-slate-900 border-slate-800 text-slate-200 hover:border-slate-600'
                      } ${isToday ? 'ring-1 ring-cyan-400/60' : ''}`}
                    >
                      <div>{cell.day}</div>
                      {members.length > 0 && <div className="absolute bottom-1 left-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full bg-emerald-400" />}
                    </button>
                  );
                })}
              </div>
              <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 min-h-[56px]">
                {historyLoading ? (
                  <div className="text-[11px] text-slate-400 flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin" />기록 불러오는 중...</div>
                ) : selectedHistoryDate ? (
                  <div className="space-y-1">
                    <div className="text-[11px] font-black text-amber-300">{selectedHistoryDate} 출석 {selectedHistoryRecords.length}명</div>
                    <div className="text-[11px] text-slate-300 leading-relaxed space-y-0.5">
                      {selectedHistoryRecords.length > 0 ? selectedHistoryRecords.map((r) => {
                        const rec = typeof r === 'string' ? { member: r, kstTime: '' } : r;
                        return <div key={rec.member} className="flex justify-between gap-2"><span>{rec.member}</span><span className="text-slate-400 font-mono">{rec.kstTime ? rec.kstTime.slice(0,8) : '시간 미기록'}</span></div>;
                      }) : '출석 기록이 없습니다.'}
                    </div>
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-400">날짜를 선택하면 출석한 유저를 볼 수 있습니다.</div>
                )}
              </div>
            </div>
          )}

          {/* 오늘 출석 현황 요약 */}
          <div className="pt-2 border-t border-slate-800/80 text-[11px] space-y-1.5">
            <div className="p-2.5 rounded-xl bg-slate-950/80 border border-slate-800 flex items-center justify-between">
              <div className="text-slate-400 font-bold">오늘 00:00~23:59 출석</div>
              <div className="text-amber-300 font-mono font-black">{activeClaimedList.length}명 수령</div>
            </div>
            {(state?.claimedRecords || []).length > 0 && (
              <div className="p-2.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-0.5">
                {(state?.claimedRecords || []).map((r) => (
                  <div key={r.member} className="flex justify-between gap-2 text-slate-300">
                    <span>{r.member}</span>
                    <span className="text-slate-400 font-mono">{r.kstTime ? r.kstTime.slice(0,8) : '시간 미기록'}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
