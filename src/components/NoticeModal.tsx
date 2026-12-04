'use client';

import React from 'react';
import { X, Bell, Wallet, Gift, RotateCcw, Trophy, Sparkles } from 'lucide-react';

interface NoticeModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/** 2026-12-03: 기존 공지를 모두 정리하고 시즌 전환 공지만 남김 · 12-04: 평가 기준 완화 공지 추가 */
export const NoticeModal: React.FC<NoticeModalProps> = ({ isOpen, onClose }) => {
  if (!isOpen) return null;

  const lines: { icon: React.ReactNode; text: React.ReactNode }[] = [
    { icon: <Trophy className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />, text: <>식사배틀은 현재 <strong className="text-white">시즌1</strong> 입니다.</> },
    { icon: <Wallet className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />, text: <>운영자 지갑을 <strong className="text-white">식사배틀 지갑</strong>과 <strong className="text-white">가챠 지갑</strong>으로 분리했습니다.</> },
    { icon: <Gift className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />, text: <>지금 남아있는 식사배틀의 <strong className="text-amber-300">마지막 10WIN 리워드</strong> 지급 후 시즌2로 전환합니다.</> },
    { icon: <RotateCcw className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />, text: <>시즌2에서는 기존의 <strong className="text-white">WIN 기록과 잔여 지급 리워드는 모두 말소</strong> 됩니다.</> },
    { icon: <Gift className="w-4 h-4 text-violet-400 shrink-0 mt-0.5" />, text: <>식사배틀 시즌2에서는 승점에 대한 보상을 <strong className="text-violet-300">가챠권</strong>으로 지급 예정 중입니다.</> },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-sm animate-fade-in overflow-y-auto" onClick={onClose}>
      <div className="bg-slate-900 border border-slate-700 w-full max-w-lg rounded-2xl shadow-2xl overflow-hidden my-auto" onClick={(e) => e.stopPropagation()}>
        {/* 헤더 */}
        <div className="px-5 py-4 bg-gradient-to-r from-blue-950/60 via-slate-900 to-slate-900 border-b border-blue-500/20 flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-blue-500 to-indigo-500 flex items-center justify-center shadow-md">
              <Bell className="w-4 h-4 text-white" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-black text-white">AIAL Winner 공지사항</h2>
              <p className="text-[11px] text-slate-400">식사배틀 시즌 전환 안내</p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 본문 */}
        <div className="p-5 text-xs sm:text-sm text-slate-200 space-y-3">
          {/* 261204: AI 평가 기준 완화 */}
          <div className="bg-slate-950/80 rounded-xl border border-emerald-500/40 overflow-hidden">
            <div className="px-4 py-3 flex items-center justify-between gap-2 border-b border-slate-800/80">
              <div className="flex items-center gap-2.5 min-w-0 overflow-x-auto no-scrollbar touch-pan-x">
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 shrink-0">📌 261204 공지</span>
                <span className="text-xs sm:text-sm font-bold text-white whitespace-nowrap shrink-0 pr-1">AI 식사 평가 기준 완화 안내</span>
              </div>
              <span className="text-[11px] text-slate-400 shrink-0">2026-12-04</span>
            </div>
            <div className="p-4 space-y-2.5 leading-relaxed font-medium">
              <p className="flex items-start gap-2">
                <Sparkles className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>그동안 점수가 <strong className="text-white">88점 부근에서 잘 넘어가지 않던</strong> 문제가 있어 AI 평가 기준을 완화했습니다(추가사항: 이전의 평가 방식으로 회귀하고 88점 벽만 뚫음).</span>
              </p>
              <p className="flex items-start gap-2">
                <Trophy className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>점수는 그대로 0점 ~ 100점이며, 평범한 일상 식사는 예전처럼 냉정하게 평가하되 누가 봐도 특별하고 공들인 식사는 88점에 머물지 않고 <strong className="text-emerald-300">90점 이상</strong>을 받을 수 있습니다.</span>
              </p>
              <p className="flex items-start gap-2">
                <Bell className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                <span>이미 매겨진 점수는 바뀌지 않고, 앞으로 등록되는 식사부터 적용됩니다.</span>
              </p>
            </div>
          </div>
          <div className="bg-slate-950/80 rounded-xl border border-amber-500/40 overflow-hidden">
            <div className="px-4 py-3 flex items-center justify-between gap-2 border-b border-slate-800/80">
              <div className="flex items-center gap-2.5 min-w-0 overflow-x-auto no-scrollbar touch-pan-x">
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30 shrink-0">📌 261203 공지</span>
                <span className="text-xs sm:text-sm font-bold text-white whitespace-nowrap shrink-0 pr-1">식사배틀 시즌1 종료 및 시즌2 전환 안내</span>
              </div>
              <span className="text-[11px] text-slate-400 shrink-0">2026-12-03</span>
            </div>
            <div className="p-4 space-y-2.5 leading-relaxed font-medium">
              {lines.map((l, i) => (
                <p key={i} className="flex items-start gap-2">
                  {l.icon}
                  <span>{l.text}</span>
                </p>
              ))}
            </div>
          </div>
        </div>

        <div className="p-4 bg-slate-950/60 border-t border-slate-800 flex justify-end">
          <button onClick={onClose} className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold transition-colors cursor-pointer">
            확인
          </button>
        </div>
      </div>
    </div>
  );
};
