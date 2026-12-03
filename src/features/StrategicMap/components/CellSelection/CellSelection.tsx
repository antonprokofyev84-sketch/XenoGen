import { useGameState } from '@/state/useGameState';
import { useMapInteractionStore } from '@/state/useMapInteractionStore';
import { TravelManager } from '@/systems/travel/travelManager';

interface CellSelectionProps {
  cellSize: number;
  readOnly?: boolean;
}

export const CellSelection = ({ cellSize, readOnly = false }: CellSelectionProps) => {
  const focusedCellId = useMapInteractionStore((state) => state.focusedPoiId);
  const travelToPoi = useGameState((state) => state.world.actions.travelToPoi);

  const canMove = useGameState(
    (state) =>
      !readOnly &&
      focusedCellId !== null &&
      TravelManager.computeTravel(state, focusedCellId).canTravel,
  );

  if (!focusedCellId) {
    return null;
  }

  const [col, row] = focusedCellId.split('-').map(Number);
  const x = col * cellSize;
  const y = row * cellSize;

  return (
    <rect
      className={`selectionFrame${canMove ? ' canMove' : ''}`}
      x={x}
      y={y}
      width={cellSize}
      height={cellSize}
      onClick={canMove ? () => travelToPoi(focusedCellId) : undefined}
    />
  );
};
