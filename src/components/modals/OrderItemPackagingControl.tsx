import React from 'react';
import { Package } from 'lucide-react';
import { CustomizedItemSelection } from '../../types';
import {
  DAILY_MENU_COMPLETE_PACKAGING_FEE,
  DAILY_MENU_NO_SOUP_PACKAGING_FEE,
  doesDailyMenuModifiersHaveSoup,
  isDailyMenuTarget,
} from '../../utils/packagingUtils';
import { formatCOP } from '../../utils/calculations';

interface OrderItemPackagingControlProps {
  item: CustomizedItemSelection;
  isDailyMenu?: boolean;
  onToggleTakeout: (lineItemId: string, isTakeout: boolean) => void;
  onChangePackagingFee: (lineItemId: string, rawValue: string) => void;
  compact?: boolean;
}

export const OrderItemPackagingControl: React.FC<OrderItemPackagingControlProps> = ({
  item,
  isDailyMenu,
  onToggleTakeout,
  onChangePackagingFee,
  compact = false,
}) => {
  const isTakeout = Boolean(item.isTakeout);
  const packagingFee = isTakeout ? item.packagingFee || 0 : 0;
  const isDaily = isDailyMenuTarget({
    productId: item.productId,
    productName: item.productName,
    isDailyMenu,
    selectedModifiers: item.selectedModifiers,
  });
  const hasSoup = isDaily ? doesDailyMenuModifiersHaveSoup(item.selectedModifiers) : false;
  const suggestedFee = isDaily
    ? hasSoup
      ? DAILY_MENU_COMPLETE_PACKAGING_FEE
      : DAILY_MENU_NO_SOUP_PACKAGING_FEE
    : 0;

  const lineId = item.lineItemId || item.productId;
  const checkboxId = `takeout-${lineId}`;

  return (
    <div
      className={`mt-2 rounded-lg border transition-colors ${
        isTakeout
          ? 'bg-amber-950/35 border-[#d4af37]/50'
          : 'bg-[#121117]/80 border-[#2d281e]'
      } ${compact ? 'px-2 py-1.5' : 'px-2.5 py-2'}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          htmlFor={checkboxId}
          className="inline-flex items-center gap-1.5 cursor-pointer select-none text-[11px] font-bold text-[#fef3c7]"
        >
          <input
            id={checkboxId}
            type="checkbox"
            checked={isTakeout}
            onChange={(e) => onToggleTakeout(item.lineItemId || '', e.target.checked)}
            className="w-3.5 h-3.5 rounded accent-[#d4af37] cursor-pointer"
          />
          <Package className={`w-3.5 h-3.5 shrink-0 ${isTakeout ? 'text-[#d4af37]' : 'text-[#a8a29e]'}`} />
          <span>Empacar / Para llevar</span>
        </label>

        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-semibold text-[#a8a29e]">Empaque $</span>
          <input
            type="number"
            min={0}
            step={500}
            inputMode="numeric"
            aria-label={`Costo de empaque para ${item.productName}`}
            placeholder={isTakeout ? '0' : suggestedFee > 0 ? String(suggestedFee) : '0'}
            value={isTakeout && packagingFee > 0 ? packagingFee : isTakeout ? '' : ''}
            onChange={(e) => onChangePackagingFee(item.lineItemId || '', e.target.value)}
            className={`w-20 px-2 py-0.5 rounded-md border text-[11px] font-mono font-bold text-right focus:outline-none focus:border-[#d4af37] transition-colors ${
              isTakeout
                ? 'bg-[#18171f] border-[#d4af37]/60 text-[#d4af37]'
                : 'bg-[#18171f]/60 border-[#2d281e] text-[#a8a29e]'
            }`}
          />
        </div>
      </div>

      {isTakeout && (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[10px] text-[#a8a29e]">
          {isDaily ? (
            <span className="text-amber-300 font-medium">
              {hasSoup
                ? `Almuerzo completo: +${formatCOP(DAILY_MENU_COMPLETE_PACKAGING_FEE)} sugerido`
                : `Sin sopa: +${formatCOP(DAILY_MENU_NO_SOUP_PACKAGING_FEE)} sugerido`}
            </span>
          ) : (
            <span>Empaque adicional por unidad</span>
          )}
          {packagingFee > 0 && (
            <span className="font-mono font-bold text-[#d4af37]">
              +{formatCOP(packagingFee * Math.max(1, item.quantity || 1))}
              {item.quantity > 1 ? ` (${formatCOP(packagingFee)} c/u)` : ''}
            </span>
          )}
        </div>
      )}
    </div>
  );
};
