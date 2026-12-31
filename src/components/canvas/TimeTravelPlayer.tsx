import { useState, useEffect, useRef } from 'react';
import { Panel } from '@xyflow/react';
import { useDiagramStore } from '../../store/useDiagramStore';
import { Play, Pause, Rewind, FastForward, X } from 'lucide-react';
import { useStore } from 'zustand';

interface TimeTravelPlayerProps {
  onClose?: () => void;
}

export function TimeTravelPlayer({ onClose }: TimeTravelPlayerProps) {
  const temporal = useDiagramStore.temporal;
  // Subscribe to each slice separately so the default Object.is equality
  // check actually works (returning a new object {} from the selector would
  // re-render on every store change).
  const pastStates = useStore(temporal, (s) => s.pastStates);
  const futureStates = useStore(temporal, (s) => s.futureStates);
  const presentationMode = useDiagramStore((s) => s.presentationMode);
  const isLocked = useDiagramStore((s) => s.isLocked);
  
  const [isPlaying, setIsPlaying] = useState(false);
  const playIntervalRef = useRef<number | null>(null);

  const totalStates = pastStates.length + futureStates.length;
  const currentIndex = pastStates.length;

  const clearPlayInterval = () => {
    if (playIntervalRef.current !== null) {
      clearInterval(playIntervalRef.current);
      playIntervalRef.current = null;
    }
  };

  const stopPlayback = () => {
    setIsPlaying(false);
    clearPlayInterval();
  };

  useEffect(() => {
    return () => {
      clearPlayInterval();
    };
  }, []);

  // Stop playback automatically when we reach the end of history or enter read-only modes.
  useEffect(() => {
    if (isPlaying && (futureStates.length === 0 || presentationMode || isLocked)) {
      stopPlayback();
    }
  }, [isPlaying, futureStates.length, presentationMode, isLocked]);

  const handleScrub = (e: React.ChangeEvent<HTMLInputElement>) => {
    // Pause playback to prevent the interval from racing with manual scrub
    stopPlayback();
    const targetIndex = parseInt(e.target.value, 10);
    if (Number.isNaN(targetIndex)) return;
    const delta = targetIndex - currentIndex;
    
    if (delta > 0) {
      temporal.getState().redo(delta);
    } else if (delta < 0) {
      temporal.getState().undo(Math.abs(delta));
      // If a debounced history entry flushed during undo(), pastStates grew by 1.
      const extra = temporal.getState().pastStates.length - targetIndex;
      if (extra > 0) {
        temporal.getState().undo(extra);
      }
    }
  };

  const togglePlay = () => {
    if (totalStates === 0) return;
    if (isPlaying) {
      stopPlayback();
    } else {
      // If we're at the end (no future states), jump back to start before playing.
      if (futureStates.length === 0 && pastStates.length > 0) {
        temporal.getState().undo(pastStates.length);
        const remaining = temporal.getState().pastStates.length;
        if (remaining > 0) {
          temporal.getState().undo(remaining);
        }
      }
      
      setIsPlaying(true);
      clearPlayInterval();
      playIntervalRef.current = window.setInterval(() => {
        const { futureStates: future } = temporal.getState();
        if (future.length > 0) {
          temporal.getState().redo(1);
        } else {
          // Reached the end — stop.
          stopPlayback();
        }
      }, 500);
    }
  };

  const handleRewind = () => {
    stopPlayback();
    if (pastStates.length > 0) {
      temporal.getState().undo(1);
    }
  };

  const handleFastForward = () => {
    stopPlayback();
    if (futureStates.length > 0) {
      temporal.getState().redo(1);
    }
  };

  if (presentationMode || isLocked) return null;
  if (totalStates === 0 && !onClose) return null;

  return (
    <Panel position="bottom-center" className="!mb-20 z-50 pointer-events-auto" style={{ marginBottom: '5rem' }}>
      <div className="bg-white/90 dark:bg-slate-800/90 backdrop-blur-md rounded-2xl shadow-xl border border-gray-200/50 dark:border-gray-700/50 p-3 flex flex-col gap-2 w-[320px] xl:w-[380px] max-w-[92vw] transition-all hover:shadow-2xl">
        <div className="flex items-center justify-between px-2">
          <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">Timelapse Player</span>
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-gray-400 bg-gray-100 dark:bg-slate-700 px-2 py-0.5 rounded-full">
              {currentIndex} / {totalStates}
            </span>
            {onClose && (
              <button
                onClick={() => {
                  stopPlayback();
                  onClose();
                }}
                aria-label="Close Timelapse Player"
                title="Close Timelapse Player"
                className="p-0.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded transition-colors"
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>
        
        <div className="flex items-center gap-3">
          <button 
            onClick={handleRewind}
            disabled={pastStates.length === 0}
            aria-label="Step back"
            title="Step back"
            className="p-1.5 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-full disabled:opacity-30 transition-colors"
          >
            <Rewind size={16} />
          </button>
          
          <button 
            onClick={togglePlay}
            disabled={totalStates === 0}
            aria-label={isPlaying ? 'Pause timelapse' : 'Play timelapse'}
            title={isPlaying ? 'Pause' : 'Play'}
            className="p-2 bg-blue-500 text-white hover:bg-blue-600 rounded-full transition-colors shadow-md hover:scale-105 active:scale-95 disabled:opacity-40 disabled:pointer-events-none"
          >
            {isPlaying ? <Pause size={18} className="fill-white" /> : <Play size={18} className="fill-white" />}
          </button>
          
          <button 
            onClick={handleFastForward}
            disabled={futureStates.length === 0}
            aria-label="Step forward"
            title="Step forward"
            className="p-1.5 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-full disabled:opacity-30 transition-colors"
          >
            <FastForward size={16} />
          </button>

          <input 
            type="range" 
            min="0" 
            max={totalStates || 1} 
            value={totalStates === 0 ? 0 : currentIndex}
            disabled={totalStates === 0}
            onChange={handleScrub}
            aria-label="History timeline"
            className="flex-1 ml-2 h-2 bg-gray-200 dark:bg-gray-700 rounded-lg appearance-none cursor-pointer accent-blue-500 disabled:opacity-40 disabled:cursor-not-allowed"
          />
        </div>
      </div>
    </Panel>
  );
}
