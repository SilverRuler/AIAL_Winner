'use client';

import React, { useState, useRef } from 'react';
import { X, Lock, AlertCircle, Loader2, ShieldCheck, UserCheck, Camera, ImageUp, Trash2 } from 'lucide-react';
import { MEMBERS } from '@/constants/members';
import { MealExifAudit, MealSlot } from '@/types/meal';
import { compressImageToDataUrl } from '@/lib/storage';
import { validateMealImageExif } from '@/lib/exif';

export type AdminActionType = 'delete' | 'edit';

interface AdminAuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  actionType: AdminActionType;
  title: string;
  isOwner?: boolean;
  isAdminLoggedIn?: boolean;
  onConfirm: (
    adminId: string,
    adminPw: string,
    editData?: {
      menuName: string;
      comment: string;
      member?: string;
      imageUrl?: string;
      exifTakenAt?: string;
      exifAudit?: MealExifAudit;
    }
  ) => Promise<void>;
  initialMenuName?: string;
  initialComment?: string;
  initialMember?: string;
  // 사진 교체 지원용 (대상 게시글의 기존 사진/날짜/타임대)
  initialImageUrl?: string;
  mealDate?: string;
  mealSlot?: string;
  isNoPhoto?: boolean;
  /** AI 심사(점수/승자)가 완료된 글은 사진 교체 불가 */
  isJudged?: boolean;
}

export const AdminAuthModal: React.FC<AdminAuthModalProps> = ({
  isOpen,
  onClose,
  actionType,
  title,
  isOwner = false,
  isAdminLoggedIn = false,
  onConfirm,
  initialMenuName = '',
  initialComment = '',
  initialMember = '',
  initialImageUrl = '',
  mealDate = '',
  mealSlot = '점심',
  isNoPhoto = false,
  isJudged = false,
}) => {
  const [adminId, setAdminId] = useState('');
  const [adminPw, setAdminPw] = useState('');
  const [menuName, setMenuName] = useState(initialMenuName);
  const [comment, setComment] = useState(initialComment);
  const [member, setMember] = useState(initialMember);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // 사진 교체 상태
  const [newImageUrl, setNewImageUrl] = useState('');
  const [newExifTakenAt, setNewExifTakenAt] = useState('');
  const [newExifAudit, setNewExifAudit] = useState<MealExifAudit | undefined>(undefined);
  const [isProcessingImage, setIsProcessingImage] = useState(false);
  const [imageNotice, setImageNotice] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  // 세션/로컬스토리지에 이미 관리자 로그인 되어있는지 확인
  const hasSavedAdminSession = React.useMemo(() => {
    if (isAdminLoggedIn) return true;
    if (typeof window === 'undefined') return false;
    return (
      sessionStorage.getItem('aial_is_admin') === 'true' ||
      localStorage.getItem('aial_is_admin') === 'true' ||
      sessionStorage.getItem('aial_admin_id') === 'aaa' ||
      localStorage.getItem('aial_admin_id') === 'aaa'
    );
  }, [isAdminLoggedIn, isOpen]);

  // 본인 작성 기기이거나 관리자 로그인 상태면 별도 비밀번호 입력 불필요
  const requiresAdminInput = !isOwner && !hasSavedAdminSession;
  const canChangeMember = hasSavedAdminSession || requiresAdminInput;

  React.useEffect(() => {
    if (isOpen) {
      setAdminId('');
      setAdminPw('');
      setMenuName(initialMenuName);
      setComment(initialComment);
      setMember(initialMember);
      setErrorMsg('');
      setNewImageUrl('');
      setNewExifTakenAt('');
      setNewExifAudit(undefined);
      setImageNotice('');
      setIsProcessingImage(false);
    }
  }, [isOpen, initialMenuName, initialComment, initialMember]);

  // 교체할 사진 선택 — 신규 등록과 동일한 EXIF/타임대 검증을 거친 뒤 압축해서 보관
  const handlePickImage = async (file: File | undefined, isDirectCamera: boolean) => {
    if (!file) return;
    setErrorMsg('');
    setImageNotice('');
    setIsProcessingImage(true);
    try {
      const exifCheck = await validateMealImageExif(
        file,
        mealDate,
        (mealSlot || '점심') as MealSlot,
        isDirectCamera
      );

      const isAdminBypass =
        hasSavedAdminSession ||
        (adminId.trim() === 'aaa' && adminPw === 'bbb');

      if (!exifCheck.isValid && !isAdminBypass) {
        setErrorMsg(
          exifCheck.errorMessage ||
            `해당 타임대(${mealDate} ${mealSlot})에 촬영된 사진이 아닙니다.`
        );
        setNewImageUrl('');
        setNewExifTakenAt('');
        return;
      }

      const dataUrl = await compressImageToDataUrl(file);
      if (!dataUrl) {
        setErrorMsg('이미지 처리에 실패했습니다. 다른 사진으로 시도해주세요.');
        return;
      }

      setNewImageUrl(dataUrl);
      const takenAt =
        exifCheck.photoDate && exifCheck.photoTime
          ? `${exifCheck.photoDate} ${exifCheck.photoTime}`
          : '';
      setNewExifTakenAt(takenAt);
      setNewExifAudit(exifCheck.audit);
      setImageNotice(
        takenAt ? `촬영 일시 확인됨: ${takenAt}` : '사진이 선택되었습니다.'
      );
    } catch (err: any) {
      setErrorMsg(err?.message || '이미지 처리 중 오류가 발생했습니다.');
    } finally {
      setIsProcessingImage(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (cameraInputRef.current) cameraInputRef.current.value = '';
    }
  };

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    let effAdminId = adminId.trim();
    let effAdminPw = adminPw.trim();

    if (requiresAdminInput) {
      if (!effAdminId || !effAdminPw) {
        setErrorMsg('관리자 아이디와 비밀번호를 모두 입력해주세요.');
        return;
      }
    } else if (hasSavedAdminSession) {
      effAdminId =
        (typeof window !== 'undefined' &&
          (sessionStorage.getItem('aial_admin_id') || localStorage.getItem('aial_admin_id'))) ||
        'aaa';
      effAdminPw =
        (typeof window !== 'undefined' &&
          (sessionStorage.getItem('aial_admin_pw') || localStorage.getItem('aial_admin_pw'))) ||
        'bbb';
    } else {
      // 작성자 본인 기기 인증 모드: 관리자 자격 증명 없이 서버의 기기/IP/UA 검증으로 처리
      effAdminId = '';
      effAdminPw = '';
    }

    try {
      setIsSubmitting(true);
      if (typeof window !== 'undefined' && effAdminId === 'aaa' && effAdminPw === 'bbb') {
        sessionStorage.setItem('aial_is_admin', 'true');
        sessionStorage.setItem('aial_admin_id', 'aaa');
        sessionStorage.setItem('aial_admin_pw', 'bbb');
        localStorage.setItem('aial_is_admin', 'true');
        localStorage.setItem('aial_admin_id', 'aaa');
        localStorage.setItem('aial_admin_pw', 'bbb');
      }
      await onConfirm(
        effAdminId,
        effAdminPw,
        actionType === 'edit'
          ? {
              menuName,
              comment,
              member: canChangeMember ? member : undefined,
              ...(newImageUrl && !isJudged
                ? { imageUrl: newImageUrl, exifTakenAt: newExifTakenAt, exifAudit: newExifAudit }
                : {}),
            }
          : undefined
      );
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || '인증 또는 처리에 실패했습니다.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-sm animate-fade-in overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="bg-slate-900 border border-slate-700 w-full max-w-md rounded-2xl shadow-2xl overflow-hidden my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 헤더 */}
        <div className="px-5 py-4 bg-slate-800/80 border-b border-slate-700/80 flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <div
              className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                actionType === 'delete'
                  ? 'bg-rose-500/20 text-rose-400'
                  : isOwner && !hasSavedAdminSession
                  ? 'bg-emerald-500/20 text-emerald-400'
                  : 'bg-amber-500/20 text-amber-400'
              }`}
            >
              {hasSavedAdminSession ? (
                <ShieldCheck className="w-4 h-4" />
              ) : isOwner ? (
                <UserCheck className="w-4 h-4" />
              ) : (
                <Lock className="w-4 h-4" />
              )}
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-white">
                {isOwner && !hasSavedAdminSession
                  ? actionType === 'delete'
                    ? '내 식사 게시글 삭제'
                    : '내 식사 게시글 수정'
                  : actionType === 'delete'
                  ? '식사 기록 삭제'
                  : '식사 기록 수정'}
              </h3>
              <p className="text-[11px] text-slate-400">
                {hasSavedAdminSession
                  ? `관리자 권한으로 바로 ${actionType === 'delete' ? '삭제' : '수정'}합니다.`
                  : isOwner
                  ? `본인 작성 기기 인증됨 · 바로 ${actionType === 'delete' ? '삭제' : '수정'}할 수 있습니다.`
                  : `작성자 본인 기기 또는 관리자만 ${actionType === 'delete' ? '삭제' : '수정'}할 수 있습니다.`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 폼 */}
        <form onSubmit={handleSubmit} className="p-5 space-y-3.5 max-h-[80vh] overflow-y-auto">
          {errorMsg && (
            <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs flex items-center space-x-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{errorMsg}</span>
            </div>
          )}

          {actionType === 'delete' ? (
            <div className="space-y-2">
              <div className="text-xs text-slate-300 bg-slate-950 p-3 rounded-xl border border-slate-800 font-medium">
                삭제 대상: <span className="text-rose-400 font-bold">{title}</span>
              </div>
              {isOwner && !hasSavedAdminSession && (
                <p className="text-[11px] text-slate-400 leading-relaxed px-1">
                  삭제 후에도 해당 타임대가 마감 전이라면 다시 등록할 수 있습니다. (가챠권은 타임당 최초 1회만 지급됩니다.)
                </p>
              )}
            </div>
          ) : (
            /* 수정 모드: 메뉴명, 코멘트 수정 (+ 관리자일 때만 대상 멤버 변경) */
            <div className="space-y-3 pt-1">
              {canChangeMember && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-bold text-slate-300">
                      작성 멤버 (대상 변경)
                    </label>
                    {member && (
                      <span className="text-xs font-bold text-amber-400">
                        선택: {member}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5 max-h-36 overflow-y-auto p-1.5 bg-slate-950 rounded-xl border border-slate-800">
                    {MEMBERS.map((m) => {
                      const isSelected = member === m.name;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setMember(m.name)}
                          className={`py-1.5 px-1.5 rounded-lg text-xs font-bold border transition-all text-center truncate cursor-pointer ${
                            isSelected
                              ? 'bg-amber-500 text-slate-950 border-amber-400 font-extrabold shadow-sm scale-102'
                              : `${m.avatarBg} ${m.borderColor} hover:border-slate-500`
                          }`}
                        >
                          {m.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 사진 교체 (일반 사용자는 AI 심사 완료 시 잠금, 관리자는 항상 허용) */}
              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1.5">
                  사진{' '}
                  {isJudged && !hasSavedAdminSession ? (
                    <span className="text-slate-500 font-medium">(심사 완료 · 교체 불가)</span>
                  ) : newImageUrl ? (
                    <span className="text-amber-400">(교체 예정)</span>
                  ) : (
                    <span className="text-slate-500 font-medium">(변경 안 하려면 그대로 두세요)</span>
                  )}
                </label>

                {isJudged && !hasSavedAdminSession ? (
                  <div className="flex items-start gap-2.5 p-2.5 bg-slate-950 rounded-xl border border-slate-800">
                    <div className="w-20 h-20 rounded-lg overflow-hidden bg-slate-900 border border-slate-800 shrink-0 flex items-center justify-center">
                      {isNoPhoto || !initialImageUrl ? (
                        <span className="text-[10px] text-slate-500 text-center px-1">사진 없음</span>
                      ) : (
                        <img src={initialImageUrl} alt="현재 사진" className="w-full h-full object-cover opacity-60" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0 space-y-1">
                      <p className="text-[11px] text-amber-300 font-bold flex items-center gap-1">
                        <Lock className="w-3 h-3 shrink-0" />
                        <span>AI 심사가 완료된 사진입니다</span>
                      </p>
                      <p className="text-[10px] text-slate-500 leading-relaxed">
                        점수가 이 사진을 기준으로 산출되었기 때문에 사진은 교체할 수 없습니다.
                        메뉴 이름과 코멘트는 아래에서 수정할 수 있습니다.
                      </p>
                    </div>
                  </div>
                ) : (
                <div className="flex items-start gap-2.5 p-2.5 bg-slate-950 rounded-xl border border-slate-800">
                  <div className="w-20 h-20 rounded-lg overflow-hidden bg-slate-900 border border-slate-800 shrink-0 flex items-center justify-center">
                    {newImageUrl ? (
                      <img src={newImageUrl} alt="교체할 사진" className="w-full h-full object-cover" />
                    ) : isNoPhoto || !initialImageUrl ? (
                      <span className="text-[10px] text-slate-500 text-center px-1">사진 없음</span>
                    ) : (
                      <img src={initialImageUrl} alt="현재 사진" className="w-full h-full object-cover" />
                    )}
                  </div>

                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        disabled={isProcessingImage}
                        onClick={() => cameraInputRef.current?.click()}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-400/50 text-emerald-200 text-[11px] font-bold hover:bg-emerald-500/30 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <Camera className="w-3.5 h-3.5" />
                        <span>카메라 촬영</span>
                      </button>
                      <button
                        type="button"
                        disabled={isProcessingImage}
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-bold hover:bg-slate-700 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <ImageUp className="w-3.5 h-3.5" />
                        <span>사진 선택</span>
                      </button>
                      {newImageUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            setNewImageUrl('');
                            setNewExifTakenAt('');
                            setImageNotice('');
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300 text-[11px] font-bold hover:bg-rose-500/25 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>취소</span>
                        </button>
                      )}
                    </div>

                    {isProcessingImage ? (
                      <p className="text-[11px] text-amber-300 flex items-center gap-1">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>사진 검증 중...</span>
                      </p>
                    ) : imageNotice ? (
                      <p className="text-[11px] text-emerald-300">{imageNotice}</p>
                    ) : (
                      <p className="text-[10px] text-slate-500 leading-relaxed">
                        신규 등록과 동일하게 <strong className="text-slate-400">{mealDate} {mealSlot}</strong> 타임대에 촬영된 원본 사진만 올릴 수 있습니다.
                      </p>
                    )}
                  </div>
                </div>
                )}

                {!isJudged && (
                  <>
                    <input
                      ref={cameraInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      className="hidden"
                      onChange={(e) => handlePickImage(e.target.files?.[0], true)}
                    />
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => handlePickImage(e.target.files?.[0], false)}
                    />
                  </>
                )}
              </div>

              {/* 메뉴 이름 */}
              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">
                  메뉴 이름
                </label>
                <input
                  type="text"
                  value={menuName}
                  onChange={(e) => setMenuName(e.target.value)}
                  placeholder="예: 오늘의 한 끼"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500"
                />
              </div>

              {/* 한 줄 코멘트 */}
              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">
                  한 줄 코멘트
                </label>
                <input
                  type="text"
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="코멘트 입력"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>
          )}

          {/* 관리자 ID & PW (본인 작성 기기가 아니고 관리자 로그인도 안 된 경우에만 표시) */}
          {requiresAdminInput && (
            <div className="grid grid-cols-2 gap-2 pt-1">
              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">
                  관리자 ID
                </label>
                <input
                  type="text"
                  value={adminId}
                  onChange={(e) => setAdminId(e.target.value)}
                  placeholder="ID 입력"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">
                  관리자 비밀번호
                </label>
                <input
                  type="password"
                  value={adminPw}
                  onChange={(e) => setAdminPw(e.target.value)}
                  placeholder="비밀번호 입력"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500"
                  required
                />
              </div>
            </div>
          )}

          <div className="pt-3 border-t border-slate-800 flex justify-end space-x-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-3.5 py-2 rounded-xl text-xs font-bold text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
            >
              취소
            </button>
            <button
              type="submit"
              disabled={isSubmitting || isProcessingImage}
              className={`px-4 py-2 rounded-xl text-xs font-bold text-white transition-all flex items-center space-x-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                actionType === 'delete'
                  ? 'bg-rose-600 hover:bg-rose-500'
                  : 'bg-amber-500 text-slate-950 hover:bg-amber-400'
              }`}
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>처리 중...</span>
                </>
              ) : (
                <span>{actionType === 'delete' ? '삭제 확인' : '수정 완료'}</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
