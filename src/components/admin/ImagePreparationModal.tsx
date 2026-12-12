import React, { useState, useRef, useEffect } from 'react';
import { processTransparentAsset, ProcessImageOptions } from '../../lib/imageProcessor';
import { DEPARTMENTS } from '../../lib/constants';
import { useApplyEaseStore } from '../../lib/store';
import { isSigningTitle } from '../../lib/access';
import { SignatureAsset, StampAsset } from '../../types';
import {
  Upload,
  Crop,
  Layers,
  CheckCircle2,
  AlertTriangle,
  RotateCw,
  Sun,
  Eye,
  ShieldCheck,
  X
} from 'lucide-react';

interface ImagePreparationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaveAsset: (asset: {
    name: string;
    type: 'signature' | 'stamp';
    imageUrl: string;
    originalImageUrl: string;
    ownerName?: string;
    ownerRole?: string;
    department: string;
    opacity: number;
  }) => void;
  initialType?: 'signature' | 'stamp';
}

export const ImagePreparationModal: React.FC<ImagePreparationModalProps> = ({
  isOpen,
  onClose,
  onSaveAsset,
  initialType = 'signature'
}) => {
  const { users } = useApplyEaseStore();
  const staffUsers = users.filter((u) => u.role === 'staff' && u.active !== false);
  const departmentOptions = Array.from(
    new Set([...DEPARTMENTS, ...users.map((u) => u.department).filter(Boolean)])
  );

  const [assetType, setAssetType] = useState<'signature' | 'stamp'>(initialType);
  const [selectedStaffId, setSelectedStaffId] = useState('');
  const [assetName, setAssetName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [ownerRole, setOwnerRole] = useState('');
  const [department, setDepartment] = useState(DEPARTMENTS[0]);
  const [validationError, setValidationError] = useState<string | null>(null);

  // Original and processed image data
  const [originalDataUrl, setOriginalDataUrl] = useState<string>('');
  const [processedDataUrl, setProcessedDataUrl] = useState<string>('');
  const [isProcessing, setIsProcessing] = useState(false);

  // Background preview mode
  const [previewBg, setPreviewBg] = useState<'checkerboard' | 'white' | 'parchment'>('checkerboard');

  // Options
  const [removeWhite, setRemoveWhite] = useState(true);
  const [whiteThreshold, setWhiteThreshold] = useState(235);
  const [smoothEdges, setSmoothEdges] = useState(true);
  const [cropMargins, setCropMargins] = useState(true);
  const [opacity, setOpacity] = useState(0.95);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setAssetType(initialType);
      setValidationError(null);
    }
  }, [isOpen, initialType]);

  if (!isOpen) return null;

  const handleSelectStaff = (staffId: string) => {
    setSelectedStaffId(staffId);
    setValidationError(null);
    const staff = staffUsers.find((u) => u.id === staffId);
    if (!staff) return;
    setOwnerName(staff.name);
    setOwnerRole(staff.designation || '');
    if (staff.department) {
      setDepartment(staff.department);
    }
    if (!assetName.trim()) {
      setAssetName(`${staff.name}'s Signature`);
    }
  };

  // Run processing whenever options change
  const applyProcessing = async (sourceUrl: string) => {
    if (!sourceUrl) return;
    setIsProcessing(true);
    try {
      const opts: ProcessImageOptions = {
        removeWhiteBackground: removeWhite,
        whiteThreshold,
        smoothEdges,
        cropMargins,
        opacity
      };
      const result = await processTransparentAsset(sourceUrl, opts);
      setProcessedDataUrl(result.processedDataUrl);
    } catch (e: any) {
      console.error('Processing error:', e);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleFileSelected = (file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const dataUrl = e.target?.result as string;
      setOriginalDataUrl(dataUrl);
      if (!assetName) {
        setAssetName(file.name.replace(/\.[^/.]+$/, ''));
      }
      applyProcessing(dataUrl);
    };
    reader.readAsDataURL(file);
  };

  const handleSave = () => {
    setValidationError(null);
    if (!processedDataUrl) {
      setValidationError('Please upload an image asset first.');
      return;
    }
    if (!assetName.trim()) {
      setValidationError('Please provide an asset name.');
      return;
    }
    if (assetType === 'signature' && (!ownerName.trim() || !ownerRole.trim())) {
      setValidationError('Please select a staff officer or enter both Signatory Name and Official Role / Title.');
      return;
    }

    const compactOriginalUrl =
      originalDataUrl && originalDataUrl.length < 200_000 ? originalDataUrl : processedDataUrl;

    onSaveAsset({
      name: assetName.trim(),
      type: assetType,
      imageUrl: processedDataUrl,
      originalImageUrl: compactOriginalUrl,
      ownerName: assetType === 'signature' ? ownerName.trim() : undefined,
      ownerRole: assetType === 'signature' ? ownerRole.trim() : undefined,
      department,
      opacity
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="bg-white rounded-2xl max-w-4xl w-full p-4 sm:p-6 shadow-2xl border border-slate-200 max-h-[90dvh] overflow-y-auto space-y-4 sm:space-y-6">
        {/* Header */}
        <div className="flex items-start sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-slate-900">
              Interactive Signature & Stamp Asset Preparation Tool
            </h2>
            <p className="text-xs text-slate-500">
              Extract transparent PNG assets with canvas-level background thresholding, edge antialiasing, and margin trimming.
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-600 rounded"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-6">
          {/* Left Column: Asset Configuration & Canvas Settings */}
          <div className="md:col-span-5 space-y-4">
            {/* Asset Type Selector */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-800 block">
                Asset Classification:
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setAssetType('signature')}
                  className={`py-2 px-3 text-xs font-semibold rounded-lg border text-center transition-colors ${
                    assetType === 'signature'
                      ? 'border-[#b91c1c] bg-blue-50/50 text-[#b91c1c]'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  Electronic Signature
                </button>
                <button
                  type="button"
                  onClick={() => setAssetType('stamp')}
                  className={`py-2 px-3 text-xs font-semibold rounded-lg border text-center transition-colors ${
                    assetType === 'stamp'
                      ? 'border-[#b91c1c] bg-blue-50/50 text-[#b91c1c]'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  Official Seal / Stamp
                </button>
              </div>
            </div>

            {/* Asset Name */}
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-800 block">
                Asset Name / Description:
              </label>
              <input
                type="text"
                placeholder={assetType === 'signature' ? "Dean Wright's Signature" : 'Academic Registrar Seal'}
                value={assetName}
                onChange={(e) => setAssetName(e.target.value)}
                className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c]"
              />
            </div>

            {/* If Signature: Staff Link + Owner & Role */}
            {assetType === 'signature' && (
              <div className="space-y-3">
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-800 block">
                    Link to Staff / Officer Account:
                  </label>
                  <select
                    value={selectedStaffId}
                    onChange={(e) => handleSelectStaff(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c]"
                  >
                    <option value="">-- Select staff account to auto-fill --</option>
                    {staffUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.designation || 'Staff'}) — {u.department}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-800 block">
                      Signatory Name:
                    </label>
                    <input
                      type="text"
                      placeholder="Prof. Eleanor Wright"
                      value={ownerName}
                      onChange={(e) => {
                        setOwnerName(e.target.value);
                        setValidationError(null);
                      }}
                      className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-800 block">
                      Official Role / Title:
                    </label>
                    <input
                      type="text"
                      placeholder="Head of Department / Warden"
                      value={ownerRole}
                      onChange={(e) => {
                        setOwnerRole(e.target.value);
                        setValidationError(null);
                      }}
                      className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c]"
                    />
                  </div>
                </div>

                {ownerRole.trim() && !isSigningTitle(ownerRole) && (
                  <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2 leading-relaxed">
                    <strong>Note:</strong> "{ownerRole}" is not a signing title (faculty/reviewers cannot apply seals). Only signing officers such as Head of Department, Warden, Dean, Director, Registrar, or Senior Accounts Officer can apply signatures.
                  </p>
                )}
              </div>
            )}

            {/* Department */}
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-800 block">
                Authorized Department / Office:
              </label>
              <select
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#b91c1c]"
              >
                {departmentOptions.map(d => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>

            {/* Upload Area */}
            <div className="pt-2">
              <label className="text-xs font-bold text-slate-800 block mb-1">
                Upload Scanned Source Image:
              </label>
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-slate-300 hover:border-[#b91c1c] rounded-xl p-5 text-center cursor-pointer transition-colors bg-slate-50 hover:bg-slate-100/60"
              >
                <Upload className="w-6 h-6 text-slate-400 mx-auto mb-1.5" />
                <span className="text-xs font-semibold text-slate-700 block">
                  Click to select PNG or JPEG
                </span>
                <span className="text-[10px] text-slate-400 block mt-0.5">
                  Accepts white-paper scans or pre-existing PNGs
                </span>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleFileSelected(file);
                  }}
                  className="hidden"
                />
              </div>
            </div>

            {/* Image Processing Controls */}
            {originalDataUrl && (
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3 pt-3">
                <h4 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-[#b91c1c]" />
                  Transparency & Margin Filters
                </h4>

                {/* Remove White Background Toggle */}
                <div className="space-y-1">
                  <label className="flex items-center gap-2 cursor-pointer text-xs font-medium text-slate-800">
                    <input
                      type="checkbox"
                      checked={removeWhite}
                      onChange={(e) => {
                        setRemoveWhite(e.target.checked);
                        applyProcessing(originalDataUrl);
                      }}
                      className="w-4 h-4 text-[#b91c1c] rounded"
                    />
                    <span>Remove Plain White Background</span>
                  </label>
                  <p className="text-[10px] text-slate-500 pl-6">
                    Scans pixels for near-white luminance and converts them to transparent alpha.
                  </p>
                </div>

                {/* White Threshold Slider */}
                {removeWhite && (
                  <div className="space-y-1 pl-6">
                    <div className="flex justify-between text-[11px] text-slate-600">
                      <span>Luminance Threshold:</span>
                      <span className="font-mono font-bold">{whiteThreshold} / 255</span>
                    </div>
                    <input
                      type="range"
                      min="180"
                      max="254"
                      value={whiteThreshold}
                      onChange={(e) => {
                        setWhiteThreshold(Number(e.target.value));
                        applyProcessing(originalDataUrl);
                      }}
                      className="w-full accent-[#b91c1c]"
                    />
                  </div>
                )}

                {/* Margin Cropping */}
                <div className="space-y-1">
                  <label className="flex items-center gap-2 cursor-pointer text-xs font-medium text-slate-800">
                    <input
                      type="checkbox"
                      checked={cropMargins}
                      onChange={(e) => {
                        setCropMargins(e.target.checked);
                        applyProcessing(originalDataUrl);
                      }}
                      className="w-4 h-4 text-[#b91c1c] rounded"
                    />
                    <span>Auto-Crop Unnecessary Margins</span>
                  </label>
                  <p className="text-[10px] text-slate-500 pl-6">
                    Trims surrounding empty canvas space while preserving aspect ratio.
                  </p>
                </div>

                {/* Opacity Slider */}
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-slate-600">
                    <span>Document Ink Opacity:</span>
                    <span className="font-mono font-bold">{Math.round(opacity * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min="0.5"
                    max="1.0"
                    step="0.05"
                    value={opacity}
                    onChange={(e) => {
                      setOpacity(Number(e.target.value));
                      applyProcessing(originalDataUrl);
                    }}
                    className="w-full accent-[#b91c1c]"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Right Column: Live Dual-Canvas Preview */}
          <div className="md:col-span-7 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                Live Result Inspection
              </span>

              {/* Background switcher */}
              <div className="flex flex-wrap items-center gap-1 p-0.5 bg-slate-100 rounded-lg text-[11px]">
                <button
                  type="button"
                  onClick={() => setPreviewBg('checkerboard')}
                  className={`px-2 py-1 rounded transition-colors ${
                    previewBg === 'checkerboard' ? 'bg-white shadow-xs font-semibold text-slate-900' : 'text-slate-600'
                  }`}
                >
                  Transparency Grid
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewBg('white')}
                  className={`px-2 py-1 rounded transition-colors ${
                    previewBg === 'white' ? 'bg-white shadow-xs font-semibold text-slate-900' : 'text-slate-600'
                  }`}
                >
                  White Paper
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewBg('parchment')}
                  className={`px-2 py-1 rounded transition-colors ${
                    previewBg === 'parchment' ? 'bg-white shadow-xs font-semibold text-slate-900' : 'text-slate-600'
                  }`}
                >
                  Parchment
                </button>
              </div>
            </div>

            {/* Preview Box */}
            <div
              className={`h-56 sm:h-72 rounded-xl border border-slate-300 relative flex items-center justify-center p-4 sm:p-6 overflow-hidden ${
                previewBg === 'checkerboard'
                  ? 'bg-[linear-gradient(45deg,#f1f5f9_25%,transparent_25%),linear-gradient(-45deg,#f1f5f9_25%,transparent_25%),linear-gradient(45deg,transparent_75%,#f1f5f9_75%),linear-gradient(-45deg,transparent_75%,#f1f5f9_75%)] bg-[size:16px_16px] bg-[position:0_0,0_8px,8px_-8px,-8px_0]'
                  : previewBg === 'white'
                  ? 'bg-white'
                  : 'bg-amber-50/70 border-amber-200'
              }`}
            >
              {isProcessing && (
                <div className="absolute inset-0 bg-white/70 backdrop-blur-2xs flex items-center justify-center z-20">
                  <span className="text-xs font-semibold text-slate-700 animate-pulse">
                    Processing canvas pixels...
                  </span>
                </div>
              )}

              {processedDataUrl ? (
                <img
                  src={processedDataUrl}
                  alt="Processed Transparent Preview"
                  className="max-h-full max-w-full object-contain filter drop-shadow-xs"
                />
              ) : (
                <div className="text-center text-slate-400 text-xs">
                  <Eye className="w-8 h-8 mx-auto mb-2 opacity-50" />
                  <span>Upload an image to inspect transparency output</span>
                </div>
              )}
            </div>

            {/* Core Requirement Policy Notice */}
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                <strong>Institutional Security Notice:</strong> Verify that intentional white crest lines or emblem text in official seals have not been erroneously stripped before approving.
              </span>
            </div>
          </div>
        </div>

        {validationError && (
          <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800 font-medium">
            {validationError}
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-end gap-2.5 sm:gap-3 pt-4 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={!processedDataUrl}
            className="inline-flex items-center justify-center gap-1.5 px-4 sm:px-5 py-2 text-xs font-semibold text-white bg-[#b91c1c] hover:bg-[#991b1b] disabled:bg-slate-300 rounded-lg transition-colors shadow-xs"
          >
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>Store Approved Transparent Asset</span>
          </button>
        </div>
      </div>
    </div>
  );
};
