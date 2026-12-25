import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  X, Youtube, Image as ImageIcon, Upload, Play, CheckCircle2, AlertCircle,
  AlignLeft, AlignCenter, AlignRight, Loader2, FileText,
} from 'lucide-react';
import { cn } from '../lib/utils';
import { extractYouTubeId } from '../lib/youtube';
import { uploadImageFile } from '../supabase';
import { compressImageFile, resolveLocalImage } from '../utils/mediaStore';

/** Modal components extracted from App.tsx (behaviour unchanged). */
export type MediaAlign = 'left' | 'center' | 'right';
export type MediaSize = 'small' | 'medium' | 'large' | 'full';


interface ConfirmModalProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  variant?: 'danger' | 'primary';
}

export const ConfirmModal = ({ isOpen, title, message, confirmLabel = "Delete", cancelLabel = "Cancel", onConfirm, onCancel, variant = 'danger' }: ConfirmModalProps) => (
  <AnimatePresence>
    {isOpen && (
      <div
        role="dialog" aria-modal="true" aria-label={title}
        className="fixed inset-0 z-[99999] flex items-center justify-center p-4"
        style={{ background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)' }}
        onClick={onCancel}
      >
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 20 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 20 }}
          className="w-full max-w-md bg-surface border border-white/10 rounded-2xl p-6 shadow-2xl relative"
          onClick={(e) => e.stopPropagation()}
        >
          <button onClick={onCancel} className="absolute top-4 right-4 text-text/40 hover:text-text"><X className="w-5 h-5" /></button>
          <h3 className="text-xl font-bold text-text mb-2">{title}</h3>
          <p className="text-text/60 mb-8">{message}</p>
          <div className="flex justify-end gap-3">
            <button onClick={onCancel} className="px-6 py-2 rounded-xl hover:bg-white/5 transition-colors text-sm font-medium">{cancelLabel}</button>
            <button
              onClick={onConfirm}
              className={cn(
                "px-6 py-2 rounded-xl transition-colors text-sm font-medium",
                variant === 'danger' ? "bg-red-500 text-text hover:bg-red-600" : "bg-accent text-on-accent hover:bg-accent/90"
              )}
            >
              {confirmLabel}
            </button>
          </div>
        </motion.div>
      </div>
    )}
  </AnimatePresence>
);

interface PromptModalProps {
  isOpen: boolean;
  title: string;
  defaultValue: string;
  onConfirm: (value: string) => void;
  onCancel: () => void;
}

const PromptModalContent = ({ isOpen, title, defaultValue, onConfirm, onCancel }: PromptModalProps) => {
  const [value, setValue] = useState(defaultValue);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleSubmit = (e?: React.SyntheticEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    const finalVal = (value || inputRef.current?.value || '').trim();
    if (finalVal) {
      onConfirm(finalVal);
    } else {
      onCancel();
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          role="dialog" aria-modal="true" aria-label={title}
        className="fixed inset-0 z-[99999] flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)' }}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              onCancel();
            }
          }}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="w-full max-w-md bg-surface border border-white/10 rounded-2xl p-6 shadow-2xl relative"
            onClick={(e) => e.stopPropagation()}
            onTouchEnd={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={onCancel}
              className="absolute top-4 right-4 text-text/40 hover:text-text cursor-pointer p-1 rounded-lg hover:bg-white/5 transition-colors"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-xl font-bold text-text mb-6">{title}</h3>
            <form

              onSubmit={handleSubmit}
              className="space-y-6"
            >
              <input
                ref={inputRef}
                autoFocus
                type="text"
                enterKeyHint="done"
                autoComplete="off"
                autoCorrect="off"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.keyCode === 13) {
                    e.preventDefault();
                    e.stopPropagation();
                    handleSubmit();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    onCancel();
                  }
                }}
                className="w-full bg-white/5 border border-white/10 rounded-xl p-3 outline-none focus:border-accent transition-colors text-text text-base"
              />
              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={onCancel}
                  className="px-6 py-2 rounded-xl hover:bg-white/5 transition-colors text-sm font-medium text-neutral-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleSubmit();
                  }}
                  className="px-6 py-2 rounded-xl bg-accent text-on-accent hover:bg-accent/90 transition-colors text-sm font-bold cursor-pointer active:scale-95 shadow-md"
                >
                  Save
                </button>
              </div>
            </form>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

export const PromptModal = (props: PromptModalProps) => (
  <PromptModalContent key={`${props.isOpen ? 'open' : 'closed'}:${props.defaultValue}`} {...props} />
);

// YouTube Extraction Helper

interface YouTubeModalProps {
  isOpen: boolean;
  onClose: () => void;
  onInsert: (url: string, align: 'left' | 'center' | 'right', size: 'small' | 'medium' | 'large' | 'full') => void;
}

const YouTubeModalContent = ({ isOpen, onClose, onInsert }: YouTubeModalProps) => {
  const [url, setUrl] = useState('');
  const [align, setAlign] = useState<'left' | 'center' | 'right'>('center');
  const [size, setSize] = useState<'small' | 'medium' | 'large' | 'full'>('medium');

  const extracted = extractYouTubeId(url);
  const isValid = Boolean(extracted);

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!isValid || !extracted) return;
    onInsert(url, align, size);
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          className="fixed inset-0 z-[99999] flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.7)', backdropFilter: 'blur(8px)' }}
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="w-full max-w-lg bg-surface border border-white/10 rounded-3xl p-6 shadow-2xl relative overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={onClose}
              className="absolute top-5 right-5 text-text/40 hover:text-text transition-colors p-1 rounded-lg hover:bg-white/5"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 mb-2">
              <div className="w-10 h-10 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center text-red-500">
                <Youtube className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-xl font-bold text-text">Embed YouTube Video</h3>
                <p className="text-xs text-text/50">Stream videos directly inside your note with custom resizing</p>
              </div>
            </div>

            <form onSubmit={handleSubmit} className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-text/60 mb-2">
                  YouTube Video Link
                </label>
                <div className="relative">
                  <input
                    autoFocus
                    type="text"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="https://www.youtube.com/watch?v=... or https://youtu.be/..."
                    className={cn(
                      "w-full bg-white/5 border rounded-2xl px-4 py-3 text-sm outline-none transition-all placeholder:text-text/30",
                      url && isValid && "border-green-500/50 focus:border-green-500",
                      url && !isValid && "border-red-500/50 focus:border-red-500",
                      !url && "border-white/10 focus:border-accent"
                    )}
                  />
                  {url && (
                    <div className="absolute right-3 top-3.5 flex items-center">
                      {isValid ? (
                        <CheckCircle2 className="w-4 h-4 text-green-400" />
                      ) : (
                        <AlertCircle className="w-4 h-4 text-red-400" />
                      )}
                    </div>
                  )}
                </div>

                {url && !isValid && (
                  <p className="text-xs text-red-400 mt-1.5 flex items-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5" /> Please enter a valid YouTube video link, shorts, or 11-character video ID.
                  </p>
                )}
                {url && isValid && extracted && (
                  <p className="text-xs text-green-400 mt-1.5 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Valid YouTube video ready to insert.
                  </p>
                )}
              </div>

              {/* Video Thumbnail Preview Card */}
              {extracted && (
                <div className="relative aspect-video rounded-2xl overflow-hidden border border-white/10 bg-black/60 group shadow-lg">
                  {/* Remote YouTube thumbnail; no static Next remote-host configuration is needed. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`https://img.youtube.com/vi/${extracted.videoId}/mqdefault.jpg`}
                    alt="Video thumbnail"
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                    <div className="w-12 h-12 rounded-full bg-red-600/90 text-text flex items-center justify-center shadow-xl">
                      <Play className="w-6 h-6 fill-white ml-0.5" />
                    </div>
                  </div>
                  <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between text-[11px] text-text/90 bg-black/80 backdrop-blur-md px-3 py-1.5 rounded-xl border border-white/10">
                    <span className="font-mono">ID: {extracted.videoId}</span>
                    {extracted.startTime ? (
                      <span className="text-accent font-medium">Starts @ {extracted.startTime}s</span>
                    ) : (
                      <span className="text-text/60">Full Video</span>
                    )}
                  </div>
                </div>
              )}

              {/* Size Selector */}
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-text/60 mb-2">
                  Player Size
                </label>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setSize('small')}
                    className={cn(
                      "py-2.5 px-3 rounded-xl border text-xs font-semibold transition-all flex flex-col items-center gap-1",
                      size === 'small'
                        ? "bg-accent text-on-accent border-accent shadow-md shadow-accent/10"
                        : "bg-white/5 border-white/10 text-text/70 hover:bg-white/10 hover:text-text"
                    )}
                  >
                    <span>Small</span>
                    <span className={cn("text-[10px]", size === 'small' ? "text-on-accent/70" : "text-text/40")}>35% width</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSize('medium')}
                    className={cn(
                      "py-2.5 px-3 rounded-xl border text-xs font-semibold transition-all flex flex-col items-center gap-1",
                      size === 'medium'
                        ? "bg-accent text-on-accent border-accent shadow-md shadow-accent/10"
                        : "bg-white/5 border-white/10 text-text/70 hover:bg-white/10 hover:text-text"
                    )}
                  >
                    <span>Medium</span>
                    <span className={cn("text-[10px]", size === 'medium' ? "text-on-accent/70" : "text-text/40")}>65% width</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSize('large')}
                    className={cn(
                      "py-2.5 px-3 rounded-xl border text-xs font-semibold transition-all flex flex-col items-center gap-1",
                      size === 'large'
                        ? "bg-accent text-on-accent border-accent shadow-md shadow-accent/10"
                        : "bg-white/5 border-white/10 text-text/70 hover:bg-white/10 hover:text-text"
                    )}
                  >
                    <span>Large</span>
                    <span className={cn("text-[10px]", size === 'large' ? "text-on-accent/70" : "text-text/40")}>85% width</span>
                  </button>
                  <button type="button" onClick={() => setSize('full')} className={cn("py-2.5 px-3 rounded-xl border text-xs", size === 'full' ? "bg-accent text-on-accent" : "bg-white/5 text-text")}><span>Full</span><br /><span>100% width</span></button>
                </div>
              </div>

              {/* Alignment Selector */}
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-text/60 mb-2">
                  Alignment
                </label>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setAlign('left')}
                    className={cn(
                      "py-2.5 px-3 rounded-xl border text-xs font-semibold transition-all flex items-center justify-center gap-2",
                      align === 'left'
                        ? "bg-accent text-on-accent border-accent shadow-md shadow-accent/10"
                        : "bg-white/5 border-white/10 text-text/70 hover:bg-white/10 hover:text-text"
                    )}
                  >
                    <AlignLeft className="w-4 h-4" /> Left
                  </button>
                  <button
                    type="button"
                    onClick={() => setAlign('center')}
                    className={cn(
                      "py-2.5 px-3 rounded-xl border text-xs font-semibold transition-all flex items-center justify-center gap-2",
                      align === 'center'
                        ? "bg-accent text-on-accent border-accent shadow-md shadow-accent/10"
                        : "bg-white/5 border-white/10 text-text/70 hover:bg-white/10 hover:text-text"
                    )}
                  >
                    <AlignCenter className="w-4 h-4" /> Center
                  </button>
                  <button
                    type="button"
                    onClick={() => setAlign('right')}
                    className={cn(
                      "py-2.5 px-3 rounded-xl border text-xs font-semibold transition-all flex items-center justify-center gap-2",
                      align === 'right'
                        ? "bg-accent text-on-accent border-accent shadow-md shadow-accent/10"
                        : "bg-white/5 border-white/10 text-text/70 hover:bg-white/10 hover:text-text"
                    )}
                  >
                    <AlignRight className="w-4 h-4" /> Right
                  </button>
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-white/10">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-5 py-2.5 rounded-xl hover:bg-white/5 text-text/70 hover:text-text transition-colors text-sm font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!isValid}
                  className="px-6 py-2.5 rounded-xl bg-accent text-on-accent hover:bg-accent/90 disabled:opacity-30 disabled:cursor-not-allowed transition-all text-sm font-bold flex items-center gap-2 shadow-lg shadow-accent/10"
                >
                  <Youtube className="w-4 h-4" /> Insert Video
                </button>
              </div>
            </form>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

export const YouTubeModal = (props: YouTubeModalProps) => (
  <YouTubeModalContent key={props.isOpen ? 'open' : 'closed'} {...props} />
);

interface ImageModalProps {
  isOpen: boolean;
  onClose: () => void;
  userId: string;
  onInsert: (url: string, alt: string, align: 'left' | 'center' | 'right', size: 'small' | 'medium' | 'large' | 'full') => Promise<boolean> | boolean | void;
  /** Optional batch insert used when several images are chosen at once. */
  onInsertBatch?: (items: { url: string; alt: string; align: 'left' | 'center' | 'right'; size: 'small' | 'medium' | 'large' | 'full' }[]) => Promise<boolean> | boolean | void;
}

export const cleanImageUrl = (input: string): string => {
  if (!input) return '';
  let trimmed = input.trim();
  // Strip enclosing quotes
  trimmed = trimmed.replace(/^["']|["']$/g, '');
  // Extract URL from markdown format ![alt](url) if pasted
  const mdMatch = trimmed.match(/!\[.*?\]\(([^()]+)\)/i);
  if (mdMatch) return mdMatch[1].trim();
  // Extract URL from HTML format <img src="url"> if pasted
  const htmlMatch = trimmed.match(/<img[^>]+src=["']([^"']+)["']/i);
  if (htmlMatch) return htmlMatch[1].trim();
  // Auto prefix https:// if domain starts with www. or domain path
  if (/^(www\.|[a-zA-Z0-9-]+\.[a-zA-Z]{2,}\/)/i.test(trimmed) && !trimmed.startsWith('http://') && !trimmed.startsWith('https://') && !trimmed.startsWith('data:') && !trimmed.startsWith('/')) {
    return `https://${trimmed}`;
  }
  return trimmed;
};

const ImageModalContent = ({ isOpen, onClose, userId, onInsert, onInsertBatch }: ImageModalProps) => {
  const [mode, setMode] = useState<'upload' | 'url'>('upload');
  const [url, setUrl] = useState('');
  const [alt, setAlt] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [align, setAlign] = useState<'left' | 'center' | 'right'>('center');
  const [size, setSize] = useState<'small' | 'medium' | 'large' | 'full'>('medium');
  const [isUploading, setIsUploading] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewUrlRef = useRef<string | null>(null);
  const selectedFile = selectedFiles[0] || null;

  const clearPreview = () => {
    if (previewUrlRef.current) { try { URL.revokeObjectURL(previewUrlRef.current); } catch { /* noop */ } previewUrlRef.current = null; }
    setPreviewUrl(null);
  };
  useEffect(() => () => {
    if (previewUrlRef.current) { try { URL.revokeObjectURL(previewUrlRef.current); } catch { /* noop */ } }
  }, []);

  const updateUrl = (value: string) => {
    setUrl(value);
    setImgError(false);
    setUploadError(null);
  };

  const handleFilesSelect = (files: File[]) => {
    const images = files.filter(f => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|avif|bmp|heic|heif)$/i.test(f.name));
    if (!images.length) return;
    setSelectedFiles(images);
    setImgError(false);
    setUploadError(null);
    if (!alt) setAlt(images[0].name.replace(/\.[^/.]+$/, ""));
    clearPreview();
    const objectUrl = URL.createObjectURL(images[0]);
    previewUrlRef.current = objectUrl;
    setPreviewUrl(objectUrl);
  };

  const handleUrlPaste = (e: React.ClipboardEvent) => {
    const clipboardFiles = Array.from(e.clipboardData?.files || []);
    if (clipboardFiles.length) {
      e.preventDefault();
      setMode('upload');
      handleFilesSelect(clipboardFiles);
      return;
    }

    const pastedText = e.clipboardData?.getData('text');
    if (pastedText) {
      const cleaned = cleanImageUrl(pastedText);
      if (cleaned) {
        e.preventDefault();
        updateUrl(cleaned);
      }
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    handleFilesSelect(Array.from(e.dataTransfer.files || []));
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setUploadError(null);
    if (mode === 'url') {
      const finalUrl = cleanImageUrl(url);
      if (!finalUrl) return;
      setIsUploading(true);
      try {
        const ok = await onInsert(finalUrl, alt.trim() || 'Image', align, size);
        if (ok !== false) onClose();
        else setUploadError('The image could not be inserted. It has not been added to the note — see the message above and try again.');
      } catch (err: any) {
        setUploadError(err?.message || 'The image could not be inserted. Please try again.');
      } finally { setIsUploading(false); }
    } else {
      if (!selectedFiles.length) return;
      setIsUploading(true);
      try {
        const items: { url: string; alt: string; align: 'left' | 'center' | 'right'; size: 'small' | 'medium' | 'large' | 'full' }[] = [];
        for (const file of selectedFiles) {
          const fileToUpload = await compressImageFile(file);
          const uploadedUrl = await uploadImageFile(userId, fileToUpload, file.name);
          items.push({ url: uploadedUrl, alt: alt.trim() || file.name.replace(/\.[^/.]+$/, ''), align, size });
        }
        const ok = items.length > 1 && onInsertBatch
          ? await onInsertBatch(items)
          : await onInsert(items[0].url, items[0].alt, items[0].align, items[0].size);
        if (ok !== false) onClose();
        else setUploadError('The image could not be inserted. It has not been added to the note — see the message above and try again.');
      } catch (err: any) {
        setUploadError(err?.message || "Failed to upload image. Please try again.");
      } finally {
        setIsUploading(false);
      }
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          className="fixed inset-0 z-[99999] flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.7)', backdropFilter: 'blur(8px)' }}
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="w-full max-w-lg bg-surface border border-white/10 rounded-3xl p-6 shadow-2xl relative overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={onClose}
              className="absolute top-5 right-5 text-text/40 hover:text-text transition-colors p-1 rounded-lg hover:bg-white/5"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
                <ImageIcon className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-xl font-bold text-text">Insert Image</h3>
                <p className="text-xs text-text/50">Upload or link images cleanly with customizable sizing</p>
              </div>
            </div>

            {/* Mode Switcher */}
            <div className="grid grid-cols-2 gap-2 p-1 bg-white/5 rounded-2xl border border-white/10 mb-4">
              <button
                type="button"
                onClick={() => setMode('upload')}
                className={cn(
                  "py-2 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-2",
                  mode === 'upload' ? "bg-accent text-on-accent shadow-md" : "text-text/60 hover:text-text"
                )}
              >
                <Upload className="w-3.5 h-3.5" /> Upload File
              </button>
              <button
                type="button"
                onClick={() => setMode('url')}
                className={cn(
                  "py-2 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-2",
                  mode === 'url' ? "bg-accent text-on-accent shadow-md" : "text-text/60 hover:text-text"
                )}
              >
                <FileText className="w-3.5 h-3.5" /> Web Link
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === 'upload' ? (
                <div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={(e) => {
                      if (e.target.files?.length) handleFilesSelect(Array.from(e.target.files));
                      e.target.value = '';
                    }}
                    className="hidden"
                  />
                  {!selectedFile ? (
                    <div
                      onClick={() => fileInputRef.current?.click()}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={handleDrop}
                      className="border-2 border-dashed border-white/10 hover:border-accent/50 rounded-2xl p-6 text-center cursor-pointer transition-all hover:bg-white/5 flex flex-col items-center justify-center gap-2"
                    >
                      <div className="w-10 h-10 rounded-xl bg-white/5 flex items-center justify-center text-text/40">
                        <Upload className="w-5 h-5" />
                      </div>
                      <p className="text-sm font-medium text-text">Click or drag & drop images here</p>
                      <p className="text-xs text-text/40">Select several at once · PNG, JPG, WebP, GIF, AVIF · compressed automatically</p>
                    </div>
                  ) : (
                    <div className="relative rounded-2xl overflow-hidden border border-white/10 bg-black/40 p-2 flex items-center gap-3">
                      {previewUrl && (
                        // A selected local file is represented by a Blob URL.
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={previewUrl} alt="Preview" className="w-16 h-16 object-cover rounded-xl border border-white/10 shrink-0" />
                      )}
                      <div className="flex-1 min-w-0 text-left">
                        <p className="text-xs font-medium text-text truncate">{selectedFiles.length > 1 ? `${selectedFiles.length} images selected` : selectedFile?.name}</p>
                        <p className="text-[11px] text-text/40">{selectedFiles.length > 1
                          ? `${(selectedFiles.reduce((sum, file) => sum + file.size, 0) / 1024 / 1024).toFixed(1)} MB total · saved one by one`
                          : `${((selectedFile?.size || 0) / 1024).toFixed(1)} KB`}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => { setSelectedFiles([]); clearPreview(); }}
                        className="p-1.5 rounded-lg hover:bg-white/10 text-text/40 hover:text-red-400 transition-colors mr-1"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-text/60 mb-2">
                    Image URL
                  </label>
                  <input
                    autoFocus
                    type="text"
                    value={url}
                    onChange={(e) => updateUrl(e.target.value)}
                    onPaste={handleUrlPaste}
                    placeholder="Paste image link or https://example.com/image.png"
                    className="w-full bg-white/5 border border-white/10 focus:border-accent rounded-2xl px-4 py-3 text-sm outline-none transition-all placeholder:text-text/30 text-text"
                  />
                  {url.trim() !== '' && (
                    <div className="mt-3 relative rounded-2xl overflow-hidden border border-white/10 bg-black/50 p-2 text-center min-h-[100px] flex flex-col items-center justify-center">
                      {!imgError ? (
                        // Note images may be local Blob URLs or arbitrary remote hosts.
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          key={cleanImageUrl(url)}
                          src={resolveLocalImage(cleanImageUrl(url))}
                          alt={alt || "Image preview"}
                          className="max-h-40 w-auto object-contain rounded-xl shadow-md"
                          onError={() => setImgError(true)}
                        />
                      ) : (
                        <div className="p-3 text-xs text-amber-400/90 flex flex-col items-center gap-1">
                          <AlertCircle className="w-5 h-5 text-amber-400 mb-1" />
                          <span>Preview blocked by host CORS policy</span>
                          <span className="text-[10px] text-text/40">The URL is stored and will be inserted directly into your note</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-text/60 mb-2">
                  Alt / Caption (Optional)
                </label>
                <input
                  type="text"
                  value={alt}
                  onChange={(e) => setAlt(e.target.value)}
                  placeholder="Descriptive label for the image"
                  className="w-full bg-white/5 border border-white/10 focus:border-accent rounded-2xl px-4 py-2.5 text-sm outline-none transition-all placeholder:text-text/30"
                />
              </div>

              {/* Sizing Presets */}
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-text/60 mb-2">
                  Display Size
                </label>
                <div className="grid grid-cols-4 gap-2">
                  {(['small', 'medium', 'large', 'full'] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setSize(s)}
                      className={cn(
                        "py-2 px-3 rounded-xl border text-xs font-semibold transition-all flex flex-col items-center gap-0.5",
                        size === s
                          ? "bg-accent text-on-accent border-accent shadow-md shadow-accent/10"
                          : "bg-white/5 border-white/10 text-text/70 hover:bg-white/10 hover:text-text"
                      )}
                    >
                      <span className="capitalize">{s}</span>
                      <span className={cn("text-[10px]", size === s ? "text-on-accent/70" : "text-text/40")}>
                        {s === 'small' ? '35%' : s === 'medium' ? '65%' : s === 'large' ? '85%' : '100%'}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Alignment Presets */}
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-text/60 mb-2">
                  Alignment
                </label>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setAlign('left')}
                    className={cn(
                      "py-2 px-3 rounded-xl border text-xs font-semibold transition-all flex items-center justify-center gap-2",
                      align === 'left' ? "bg-accent text-on-accent border-accent" : "bg-white/5 border-white/10 text-text/70 hover:bg-white/10 hover:text-text"
                    )}
                  >
                    <AlignLeft className="w-4 h-4" /> Left
                  </button>
                  <button
                    type="button"
                    onClick={() => setAlign('center')}
                    className={cn(
                      "py-2 px-3 rounded-xl border text-xs font-semibold transition-all flex items-center justify-center gap-2",
                      align === 'center' ? "bg-accent text-on-accent border-accent" : "bg-white/5 border-white/10 text-text/70 hover:bg-white/10 hover:text-text"
                    )}
                  >
                    <AlignCenter className="w-4 h-4" /> Center
                  </button>
                  <button
                    type="button"
                    onClick={() => setAlign('right')}
                    className={cn(
                      "py-2 px-3 rounded-xl border text-xs font-semibold transition-all flex items-center justify-center gap-2",
                      align === 'right' ? "bg-accent text-on-accent border-accent" : "bg-white/5 border-white/10 text-text/70 hover:bg-white/10 hover:text-text"
                    )}
                  >
                    <AlignRight className="w-4 h-4" /> Right
                  </button>
                </div>
              </div>

              {uploadError && (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-300 text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
                  <span>{uploadError}</span>
                </div>
              )}

              <div className="flex justify-end gap-3 pt-3 border-t border-white/10">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-5 py-2.5 rounded-xl hover:bg-white/5 text-text/70 hover:text-text transition-colors text-sm font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={(mode === 'upload' && !selectedFile) || (mode === 'url' && !url.trim()) || isUploading}
                  className="px-6 py-2.5 rounded-xl bg-accent text-on-accent hover:bg-accent/90 disabled:opacity-30 disabled:cursor-not-allowed transition-all text-sm font-bold flex items-center gap-2 shadow-lg shadow-accent/10"
                >
                  {isUploading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" /> Uploading...
                    </>
                  ) : (
                    <>
                      <ImageIcon className="w-4 h-4" /> Insert Image
                    </>
                  )}
                </button>
              </div>
            </form>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

export const ImageModal = (props: ImageModalProps) => (
  <ImageModalContent key={props.isOpen ? 'open' : 'closed'} {...props} />
);

// Media Layout Helper


/* ------------------------------------------------------------------ */
/* VS Visual modal: diagrams, graphs & code-made simulations.          */
/* Mirrors ImageModal (upload tab + sizing presets + anchored insert   */
/* in the parent) and adds a paste-code tab. Browser-runnable code     */
/* (HTML/SVG/JS/CSS/JSON) becomes a sandboxed visual; images route     */
/* through the classic image pipeline; other languages insert as a     */
/* fenced code block (shown, never executed).                          */
/* ------------------------------------------------------------------ */

import { Braces } from 'lucide-react';
import { blobToDataUrl } from '../utils/mediaStore';
import { registerPreparedVisual } from '../lib/visualsStore';
import {
  prepareVisualBlob, classifyByName, detectVisualFromText, extensionOf,
  stripMarkdownFence, type VisualKind,
} from '../lib/visualMarker';
import { cleanVisualSource, isZipBlob } from '../lib/codeHygiene';
import {
  bundleVisualFolder, bundleVisualZip, filesFromDataTransfer, looksLikeVisualFolder,
  type BundleFile,
} from '../lib/visualBundle';
import { isZenCardsDeckZip } from '../lib/deckImport';

export type VisualInsertResult =
  | { type: 'visual'; id: string; kind: VisualKind; title: string; align: MediaAlign; size: MediaSize }
  | { type: 'code'; code: string; language: string; title: string }
  | { type: 'image'; dataUrl: string; alt: string; align: MediaAlign; size: MediaSize };

interface VisualModalProps {
  isOpen: boolean;
  onClose: () => void;
  onInsert: (result: VisualInsertResult) => Promise<boolean> | boolean | void;
  onImportZip?: (file: File) => Promise<boolean>;
}

const VISUAL_ACCEPT = '.html,.htm,.svg,.js,.mjs,.cjs,.css,.json,.png,.jpg,.jpeg,.webp,.gif,.avif,.bmp,.txt,.md,.xml,.csv,.py,.java,.c,.cpp,.cc,.cxx,.h,.hpp,.cs,.go,.rs,.rb,.php,.swift,.kt,.sh,.ts,.tsx,.jsx,.mts,.cts,.sql,.lua,.r,.jl,.m,.mm,.pl,.hs,.dart,.scala,.groovy,.ps1,.wasm,.zip';

export const VisualModal = (props: VisualModalProps) => (
  <AnimatePresence>
    {props.isOpen && <VisualModalInner key="visual-modal" {...props} />}
  </AnimatePresence>
);

const VisualModalInner = ({ onClose, onInsert, onImportZip }: VisualModalProps) => {
  const [tab, setTab] = useState<'upload' | 'paste'>('upload');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [selectedFolder, setSelectedFolder] = useState<BundleFile[] | null>(null);
  const [title, setTitle] = useState('');
  const [codeText, setCodeText] = useState('');
  const [align, setAlign] = useState<MediaAlign>('center');
  const [size, setSize] = useState<MediaSize>('large');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const fileClassified = selectedFile ? classifyByName(selectedFile.name, selectedFile.type) : null;
  const pastePreview = React.useMemo(
    () => (codeText.trim() ? cleanVisualSource(codeText) : null),
    [codeText],
  );
  const pasteClassified = React.useMemo(
    () => (pastePreview ? detectVisualFromText(pastePreview.text) : null),
    [pastePreview],
  );

  const describe = (kind: string, runnable: boolean, language?: string) =>
    runnable
      ? (kind === 'svg' ? 'Diagram — zoomable SVG' : kind === 'js' ? 'Simulation — runs in a sandbox' : kind === 'css' ? 'Visual — CSS preview in a sandbox' : kind === 'json' ? 'Data visual — formatted JSON' : 'Simulation — interactive, sandboxed')
      : kind === 'image'
        ? 'Image — inserted with the classic image settings'
        : `Code (${language || 'text'}) — inserted as a code block (browsers cannot run it directly)`;

  const handleFile = (file: File) => {
    setError(null); setNotice(null);
    if (file.size > 25 * 1024 * 1024) { setError('That file exceeds the 25 MB limit.'); return; }
    const namedZip = /\.zip$/i.test(file.name || '') || /zip|compressed/i.test(file.type || '');
    void isZipBlob(file).then(zip => {
      if (zip && !namedZip) setNotice('ZIP archive detected by its contents — it will be bundled as a simulation.');
    }).catch(() => undefined);
    setSelectedFile(namedZip && (!file.name || !/\.zip$/i.test(file.name))
      ? new File([file], 'simulation.zip', { type: 'application/zip' })
      : file);
    setSelectedFolder(null);
    if (!title.trim()) setTitle((file.name || 'Simulation').replace(/\.[^/.]+$/, '').replace(/[-_]+/g, ' '));
  };

  const handleFolderFiles = (files: BundleFile[]) => {
    setError(null); setNotice(null);
    if (!files.length) return;
    setSelectedFolder(files);
    setSelectedFile(null);
    if (!title.trim()) {
      const first = files.find(f => /\.html?$/i.test(f.path)) || files[0];
      const root = first.path.includes('/') ? first.path.split('/')[0] : first.path.replace(/\.[^/.]+$/, '');
      setTitle(root.replace(/[-_]+/g, ' '));
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    const files = await filesFromDataTransfer(e.dataTransfer);
    if (looksLikeVisualFolder(files)) handleFolderFiles(files);
    else if (files[0]) handleFile(files[0].blob as File);
  };

  const finish = async (result: VisualInsertResult) => {
    const ok = await onInsert(result);
    if (ok !== false) onClose();
    else setError('The visual could not be inserted at the cursor — the section may have changed. Try again.');
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError(null); setNotice(null);
    setBusy(true);
    try {
      if (tab === 'paste') {
        const hygiene = pastePreview || cleanVisualSource(codeText);
        const text = hygiene.text;
        if (!text.trim()) return;
        if (hygiene.repaired) setNotice('Chat artifacts or broken syntax were cleaned before saving.');
        const classified = detectVisualFromText(text);
        if (!classified.runnable) {
          const language = classified.language && classified.language !== 'text'
            ? classified.language
            : (stripMarkdownFence(codeText).language || 'text');
          await finish({ type: 'code', code: text, language, title: title.trim() });
          return;
        }
        const defaultTitle = classified.sourceKind === 'svg' ? 'SVG diagram'
          : classified.sourceKind === 'css' ? 'CSS visual'
            : classified.sourceKind === 'json' ? 'JSON data'
              : classified.sourceKind === 'js' ? 'JavaScript simulation'
                : 'Interactive simulation';
        const prepared = await prepareVisualBlob({ text, title: title.trim() || defaultTitle });
        if (prepared.diagnostics?.length) {
          setNotice(`Script error near line ${prepared.diagnostics[0].line ?? '?'}: ${prepared.diagnostics[0].message}. Inserted with an error banner — use View source in the viewer to fix it.`);
        }
        const id = await registerPreparedVisual(prepared, 'pasted-visual');
        await finish({ type: 'visual', id, kind: prepared.kind, title: prepared.title, align, size });
        return;
      }
      if (selectedFolder) {
        const prepared = await bundleVisualFolder(selectedFolder, title.trim() || undefined);
        const id = await registerPreparedVisual(prepared, `${title.trim() || 'simulation'}/index.html`);
        await finish({ type: 'visual', id, kind: prepared.kind, title: prepared.title, align, size });
        return;
      }
      if (!selectedFile) return;
      if (/\.zip$/i.test(selectedFile.name)) {
        if (await isZenCardsDeckZip(selectedFile)) {
          if (!onImportZip) throw new Error('This is a card deck, not a simulation. Use ZIP import to add its cards as a note.');
          if (await onImportZip(selectedFile)) { onClose(); return; }
          throw new Error('The card deck could not be imported. Check its card image paths and try again.');
        }
        const prepared = await bundleVisualZip(selectedFile, title.trim() || undefined);
        const id = await registerPreparedVisual(prepared, selectedFile.name);
        await finish({ type: 'visual', id, kind: prepared.kind, title: prepared.title, align, size });
        return;
      }
      const classified = classifyByName(selectedFile.name, selectedFile.type);
      if (!classified) { setError('That file type is not supported. Use HTML, SVG, JS, CSS, JSON, a simulation ZIP, or an image.'); return; }
      if (classified.sourceKind === 'image') {
        if (selectedFile.size > 12 * 1024 * 1024) { setError('That image is large — insert it with the Image button instead so it is compressed properly.'); return; }
        const compressed = await compressImageFile(selectedFile);
        const dataUrl = await blobToDataUrl(compressed);
        await finish({ type: 'image', dataUrl, alt: title.trim() || selectedFile.name.replace(/\.[^/.]+$/, ''), align, size });
        return;
      }
      if (!classified.runnable) {
        const text = await selectedFile.text();
        await finish({ type: 'code', code: text, language: classified.language || extensionOf(selectedFile.name) || 'text', title: title.trim() });
        return;
      }
      const prepared = await prepareVisualBlob({ file: selectedFile, title: title.trim() || undefined });
      const id = await registerPreparedVisual(prepared, selectedFile.name);
      await finish({ type: 'visual', id, kind: prepared.kind, title: prepared.title, align, size });
    } catch (err: any) {
      setError(err?.message || 'The visual could not be saved. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const activeClassified = tab === 'upload' ? fileClassified : pasteClassified;
  const submitDisabled = busy || (tab === 'upload' ? !(selectedFile || selectedFolder) : !codeText.trim());

  return (
        <div
          className="fixed inset-0 z-[99999] flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.7)', backdropFilter: 'blur(8px)' }}
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="w-full max-w-lg bg-surface border border-white/10 rounded-3xl p-6 shadow-2xl relative overflow-hidden max-h-[92dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
            role="dialog" aria-modal="true" aria-label="Insert visual"
          >
            <button onClick={onClose} className="absolute top-5 right-5 text-text/40 hover:text-text transition-colors p-1 rounded-lg hover:bg-white/5" aria-label="Close">
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-2xl bg-violet-500/10 border border-violet-500/20 flex items-center justify-center text-violet-300">
                <Braces className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-xl font-bold text-text">Insert Visual <span className="text-[11px] font-sans font-bold align-middle px-1.5 py-0.5 rounded-md bg-violet-500/15 border border-violet-500/25 text-violet-300">VS</span></h3>
                <p className="text-xs text-text/50">Diagrams, graphs &amp; simulations made by code — upload, drop or paste</p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 p-1 bg-white/5 rounded-2xl border border-white/10 mb-4" role="tablist" aria-label="Visual input method">
              <button type="button" role="tab" aria-selected={tab === 'upload'} onClick={() => setTab('upload')} className={cn("py-2 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-2", tab === 'upload' ? "bg-accent text-on-accent shadow-md" : "text-text/60 hover:text-text")}>
                <Upload className="w-3.5 h-3.5" /> Upload File
              </button>
              <button type="button" role="tab" aria-selected={tab === 'paste'} onClick={() => setTab('paste')} className={cn("py-2 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-2", tab === 'paste' ? "bg-accent text-on-accent shadow-md" : "text-text/60 hover:text-text")}>
                <FileText className="w-3.5 h-3.5" /> Paste Code
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              {tab === 'upload' ? (
                <div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={VISUAL_ACCEPT}
                    onChange={(e) => { if (e.target.files?.[0]) handleFile(e.target.files[0]); e.target.value = ''; }}
                    className="hidden"
                  />
                  <input
                    ref={folderInputRef}
                    type="file"
                    multiple
                    {...({ webkitdirectory: '' } as any)}
                    onChange={(e) => {
                      const list = Array.from(e.target.files || []).map(file => ({
                        path: (file as any).webkitRelativePath || file.name, blob: file,
                      }));
                      if (list.length) handleFolderFiles(list);
                      e.target.value = '';
                    }}
                    className="hidden"
                  />
                  {!selectedFile && !selectedFolder ? (
                    <div
                      onClick={() => fileInputRef.current?.click()}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => void handleDrop(e)}
                      className="border-2 border-dashed border-white/10 hover:border-violet-400/50 rounded-2xl p-6 text-center cursor-pointer transition-all hover:bg-white/5 flex flex-col items-center justify-center gap-2"
                    >
                      <div className="w-10 h-10 rounded-xl bg-white/5 flex items-center justify-center text-text/40"><Upload className="w-5 h-5" /></div>
                      <p className="text-sm font-medium text-text">Click, drag &amp; drop, or paste a file here</p>
                      <p className="text-xs text-text/40">HTML · SVG · JS · CSS · JSON · images · any code file (≤25 MB)</p>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); folderInputRef.current?.click(); }}
                        className="mt-1 px-3 py-1.5 rounded-xl bg-violet-500/15 border border-violet-500/25 text-violet-200 hover:bg-violet-500/25 text-xs font-semibold transition-colors"
                      >
                        Upload simulation folder / ZIP
                      </button>
                      <p className="text-[11px] text-text/40">Multi-file folders are bundled into one interactive visual</p>
                    </div>
                  ) : (
                    <div className="relative rounded-2xl border border-white/10 bg-black/40 p-3 flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-violet-500/10 border border-violet-500/20 flex items-center justify-center text-violet-300 shrink-0"><Braces className="w-4.5 h-4.5" /></div>
                      <div className="flex-1 min-w-0 text-left">
                        <p className="text-xs font-medium text-text truncate">{selectedFolder ? `${selectedFolder.length} files bundled into one visual` : selectedFile!.name}</p>
                        <p className="text-[11px] text-text/40">{selectedFolder
                          ? `${selectedFolder.find(f => /\.html?$/i.test(f.path))?.path || 'no index.html'} · interactive sandbox`
                          : `${(selectedFile!.size / 1024).toFixed(1)} KB${fileClassified ? ` · ${describe(fileClassified.sourceKind, fileClassified.runnable, fileClassified.language)}` : (/\.zip$/i.test(selectedFile!.name) ? ' · simulation ZIP bundle' : '')}`}</p>
                      </div>
                      <button type="button" onClick={() => { setSelectedFile(null); setSelectedFolder(null); }} className="p-1.5 rounded-lg hover:bg-white/10 text-text/40 hover:text-red-400 transition-colors mr-1" aria-label="Remove selected file"><X className="w-4 h-4" /></button>
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-text/60 mb-2" htmlFor="vs-paste-code">Code (HTML, SVG, JS, CSS, JSON…)</label>
                  <textarea
                    id="vs-paste-code"
                    autoFocus
                    value={codeText}
                    onChange={(e) => setCodeText(e.target.value)}
                    onPaste={(e) => {
                      const file = e.clipboardData?.files?.[0];
                      if (file) { e.preventDefault(); setTab('upload'); handleFile(file); }
                    }}
                    placeholder={'Paste code here — e.g. a full HTML simulation, an <svg> diagram, JS or CSS…'}
                    className="w-full h-44 bg-white/5 border border-white/10 focus:border-accent rounded-2xl px-4 py-3 text-sm font-mono outline-none transition-all placeholder:text-text/30 text-text resize-y"
                    spellCheck={false}
                  />
                  {pasteClassified && codeText.trim() && (
                    <p className="text-[11px] text-violet-300/90 mt-1.5 flex items-center gap-1.5"><CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> Detected: {describe(pasteClassified.sourceKind, pasteClassified.runnable, pasteClassified.language)}{pastePreview?.repaired ? ' · cleaned chat artifacts/syntax' : ''}</p>
                  )}
                  {tab === 'paste' && pastePreview?.diagnostics?.length ? (
                    <p className="text-[11px] text-amber-300/90 mt-1.5 leading-relaxed" role="status">
                      Script error near line {pastePreview.diagnostics[0].line ?? '?'}: {pastePreview.diagnostics[0].message}. It will still be inserted with an error banner so you can inspect the source.
                    </p>
                  ) : null}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-text/60 mb-2" htmlFor="vs-title">Title</label>
                <input
                  id="vs-title"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Wave packet simulator"
                  className="w-full bg-white/5 border border-white/10 focus:border-accent rounded-2xl px-4 py-2.5 text-sm outline-none transition-all placeholder:text-text/30 text-text"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-text/60 mb-2">Alignment</label>
                <div className="grid grid-cols-3 gap-2">
                  {(['left', 'center', 'right'] as const).map(al => (
                    <button key={al} type="button" onClick={() => setAlign(al)} className={cn("py-2 px-3 rounded-xl border text-xs font-semibold transition-all flex items-center justify-center gap-2 capitalize", align === al ? "bg-accent text-on-accent border-accent" : "bg-white/5 border-white/10 text-text/70 hover:bg-white/10 hover:text-text")}>
                      {al === 'left' ? <AlignLeft className="w-4 h-4" /> : al === 'center' ? <AlignCenter className="w-4 h-4" /> : <AlignRight className="w-4 h-4" />}
                      {al}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-text/60 mb-2">Display Size</label>
                <div className="grid grid-cols-4 gap-2">
                  {(['small', 'medium', 'large', 'full'] as const).map(s => (
                    <button key={s} type="button" onClick={() => setSize(s)} className={cn("py-2 px-3 rounded-xl border text-xs font-semibold transition-all flex flex-col items-center gap-0.5 capitalize", size === s ? "bg-accent text-on-accent border-accent shadow-md shadow-accent/10" : "bg-white/5 border-white/10 text-text/70 hover:bg-white/10 hover:text-text")}>
                      <span>{s}</span>
                      <span className={cn("text-[10px]", size === s ? "text-on-accent/70" : "text-text/40")}>{s === 'small' ? '35%' : s === 'medium' ? '65%' : s === 'large' ? '85%' : '100%'}</span>
                    </button>
                  ))}
                </div>
              </div>

              {activeClassified && !activeClassified.runnable && activeClassified.sourceKind === 'code' && (
                <p className="text-[11px] text-text/45 leading-relaxed">Languages run only if the browser can run them (HTML/JS/CSS/SVG). Other code is inserted as a readable code block — nothing is executed.</p>
              )}

              {notice && (
                <p className="text-[11px] text-amber-300/90 leading-relaxed bg-amber-500/10 border border-amber-400/20 rounded-xl px-3 py-2" role="status">{notice}</p>
              )}

              {error && (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-300 text-xs flex items-center gap-2" role="alert">
                  <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
                  <span>{error}</span>
                </div>
              )}

              <div className="flex justify-end gap-3 pt-3 border-t border-white/10">
                <button type="button" onClick={onClose} className="px-5 py-2.5 rounded-xl hover:bg-white/5 text-text/70 hover:text-text transition-colors text-sm font-medium">Cancel</button>
                <button type="submit" disabled={submitDisabled} className="px-6 py-2.5 rounded-xl bg-accent text-on-accent hover:bg-accent/90 disabled:opacity-30 disabled:cursor-not-allowed transition-all text-sm font-bold flex items-center gap-2 shadow-lg shadow-accent/10">
                  {busy ? (<><Loader2 className="w-4 h-4 animate-spin" /> Inserting…</>) : (<><Braces className="w-4 h-4" /> Insert Visual</>)}
                </button>
              </div>
            </form>
          </motion.div>
        </div>
  );
};
