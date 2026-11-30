// Compatibility entry point. All financial arithmetic lives in the shared model.
export {
  calculateClosedPnl,
  calculateFillCosts,
  calculateSpreadPips,
  calculateUnrealizedPnl,
  entryFillPrice,
  exitFillPrice,
  lotsFromUnits,
  pipsToPriceDistance,
  pipValuePerLot,
  priceDistanceToPips,
  round,
  unitsFromLots,
  type ClosedPnl,
  type CostModel,
  type FillCosts,
} from '@atc/shared';
