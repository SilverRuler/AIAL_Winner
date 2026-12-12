'use client';

import React from 'react';
import { X, Bell, Wallet, Gift, Trophy, ShieldAlert, Camera, Sparkles } from 'lucide-react';

interface NoticeModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/** 2026-12-10: 기존 공지를 모두 비우고 식사배틀 시즌 2 시작 공지만 게시 */
export const NoticeModal: React.FC<NoticeModalProps> = ({ isOpen, onClose }) => {
  if (!isOpen) return null;

  const lines: { icon: React.ReactNode; text: React.ReactNode }[] = [
    {
      icon: <Wallet className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />,
      text: <>식사배틀 시즌1의 운영자 잔고가 모두 소진되어 <strong className="text-white">식사배틀 시즌2</strong>를 시작합니다.</>,
    },
    {
      icon: <Trophy className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />,
      text: <>식사배틀 시즌1의 기록은 <strong className="text-amber-300">영구히 저장</strong>됩니다. (명예의 전당 시즌1 탭에서 확인 가능)</>,
    },
    {
      icon: <Gift className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />,
      text: <>시즌2에서도 마찬가지로 <strong className="text-white">5WIN당 보상</strong>을 지급하며, 5WIN에 대한 보상(Reward)은 현재 고민 중에 있습니다.</>,
    },
    {
      icon: <ShieldAlert className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />,
      text: <>AI의 식사 평가 기준을 다시금 예전 방식대로 <strong className="text-emerald-300">Tight 하게</strong> 변경하였습니다.</>,
    },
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
              <p className="text-[11px] text-slate-400">식사배틀 시즌 2 안내</p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 본문 */}
        <div className="p-5 text-xs sm:text-sm text-slate-200 space-y-3">
          {/* 시즌2 사진 2장 업로드 안내 (상단 강조 카드) */}
          <div className="bg-slate-950/90 rounded-2xl border border-cyan-400/50 px-4 py-3.5 shadow-[0_0_20px_rgba(34,211,238,0.1)]">
            <div className="flex items-center gap-2 mb-1.5">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-cyan-400/15 text-cyan-200 border border-cyan-400/50 shrink-0">
                <Camera className="w-3 h-3" />
                시즌2 특별 기능
              </span>
              <span className="text-xs sm:text-sm font-black text-white">사진 최대 2장 업로드 지원</span>
            </div>
            <p className="text-[11px] sm:text-xs text-slate-300 leading-relaxed font-medium">
              한 게시물당 식사 사진을 <strong className="text-cyan-300">최대 2장</strong>까지 동시에 올릴 수 있습니다. (1장만 등록도 가능) · AI 심사위원이 <strong className="text-white">2장의 사진을 모두 함께</strong> 보고 종합 평가합니다.
            </p>
          </div>
          {/* 시즌2 새로운 평가 모델 도입 */}
          <div className="bg-slate-950/90 rounded-2xl border border-violet-400/50 px-4 py-3.5 shadow-[0_0_20px_rgba(167,139,250,0.1)]">
            <div className="flex items-center gap-2 mb-1.5">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-violet-400/15 text-violet-200 border border-violet-400/50 shrink-0">
                <Sparkles className="w-3 h-3" />
                시즌2 새로운 평가 모델 도입
              </span>
              <span className="text-xs sm:text-sm font-black text-white">Kimi 3.1 심사위원 적용</span>
            </div>
            <p className="text-[11px] sm:text-xs text-slate-300 leading-relaxed font-medium">
              식사배틀 시즌2부터 새로운 비전 AI 모델 <strong className="text-violet-300">Kimi 3.1 (moonshotai/kimi-k3.1-pro)</strong>을 도입해 음식의 디테일과 구성을 더욱 정밀하게 평가합니다.
            </p>
          </div>
          <div className="bg-slate-950/80 rounded-xl border border-amber-500/40 overflow-hidden">
            <div className="px-4 py-3 flex items-center justify-between gap-2 border-b border-slate-800/80">
              <div className="flex items-center gap-2.5 min-w-0 overflow-x-auto no-scrollbar touch-pan-x">
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30 shrink-0">📌 261210 공지</span>
                <span className="text-xs sm:text-sm font-bold text-white whitespace-nowrap shrink-0 pr-1">식사배틀 시즌 2 시작</span>
              </div>
              <span className="text-[11px] text-slate-400 shrink-0">2026-12-10</span>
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
