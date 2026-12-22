import type { ReactNode } from 'react';

import './GameScene.scss';

export function GameScene({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className="poiViewport">
      <div className={`poiScene poiTheme ${className}`}>{children}</div>
    </div>
  );
}
