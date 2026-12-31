import { memo, useEffect, useRef, useState } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  getStraightPath,
  useInternalNode,
  useReactFlow,
  Position,
  type EdgeProps,
} from '@xyflow/react';
import {
  getMarkerArrowLength,
  getSmartBezierPath,
  getSmartEdgeRouting,
  projectPointToNodeBox,
} from '../../../utils/edgeRouting';
import { useDiagramStore, getAbsolutePosition } from '../../../store/useDiagramStore';

export const SmartEdge = memo(function SmartEdge(props: EdgeProps) {
  const {
    id,
    source,
    target,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    sourceHandleId,
    targetHandleId,
    style,
    markerEnd,
    markerStart,
    label,
    labelStyle,
    labelShowBg,
    labelBgStyle,
    labelBgPadding,
    labelBgBorderRadius,
    interactionWidth,
    type = 'default',
    selected = false,
  } = props;

  const { screenToFlowPosition } = useReactFlow();
  const isLocked = useDiagramStore((s) => s.isLocked);
  const presentationMode = useDiagramStore((s) => s.presentationMode);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const currentLabel = typeof label === 'string' ? label : '';
  const [isEditing, setIsEditing] = useState(false);
  const [draftLabel, setDraftLabel] = useState(currentLabel);
  const editingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isEditing) {
      setDraftLabel(currentLabel);
    }
  }, [currentLabel, isEditing]);

  useEffect(() => {
    if (isEditing && (isLocked || presentationMode)) {
      editingRef.current = false;
      setDraftLabel(currentLabel);
      setIsEditing(false);
    }
  }, [isEditing, isLocked, presentationMode, currentLabel]);

  useEffect(() => {
    if (!isEditing) return;
    const rafId = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(rafId);
  }, [isEditing]);

  const startLabelEdit = (e: React.MouseEvent) => {
    const store = useDiagramStore.getState();
    if (store.isLocked || store.presentationMode) return;
    e.stopPropagation();
    e.preventDefault();
    setDraftLabel(currentLabel);
    editingRef.current = true;
    setIsEditing(true);
  };

  const commitLabelEdit = () => {
    if (!editingRef.current) return;
    editingRef.current = false;
    setIsEditing(false);
    const store = useDiagramStore.getState();
    if (store.isLocked || store.presentationMode) return;
    if (draftLabel !== currentLabel) {
      const theme = store.theme;
      store.updateEdge(id, {
        label: draftLabel,
        labelStyle: labelStyle ?? {
          fill: theme === 'dark' ? '#f8fafc' : '#334155',
          fontWeight: 600,
          fontSize: 13,
          fontFamily: 'system-ui, -apple-system, sans-serif',
        },
        labelBgStyle: labelBgStyle ?? {
          fill: theme === 'dark' ? '#1e293b' : '#ffffff',
          fillOpacity: 0.9,
          stroke: theme === 'dark' ? '#475569' : '#e2e8f0',
          strokeWidth: 1,
          rx: 6,
        },
        labelBgPadding: labelBgPadding ?? [8, 4],
      });
    }
  };

  const cancelLabelEdit = () => {
    editingRef.current = false;
    setDraftLabel(currentLabel);
    setIsEditing(false);
  };

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  // Attempt to read from internal node lookup
  const internalSource = useInternalNode(source);
  const internalTarget = useInternalNode(target);

  // Fallback to store if internalNode is not immediately available
  const storeNodes = useDiagramStore((s) => s.nodes);
  const sourceNode = internalSource || storeNodes.find((n) => n.id === source);
  const targetNode = internalTarget || storeNodes.find((n) => n.id === target);

  const sourceRatio = typeof (props.data as any)?.sourceRatio === 'number' ? (props.data as any).sourceRatio : 0.5;
  const targetRatio = typeof (props.data as any)?.targetRatio === 'number' ? (props.data as any).targetRatio : 0.5;

  const rawStrokeWidth = style?.strokeWidth;
  const parsedStrokeWidth =
    typeof rawStrokeWidth === 'number'
      ? rawStrokeWidth
      : typeof rawStrokeWidth === 'string'
        ? parseFloat(rawStrokeWidth)
        : NaN;
  const effectiveStrokeWidth =
    Number.isFinite(parsedStrokeWidth) && parsedStrokeWidth > 0 ? parsedStrokeWidth : 1;
  const markerStartLength = getMarkerArrowLength(markerStart, effectiveStrokeWidth);
  const markerEndLength = getMarkerArrowLength(markerEnd, effectiveStrokeWidth);

  let sx = sourceX;
  let sy = sourceY;
  let sPos = sourcePosition || Position.Right;
  let tx = targetX;
  let ty = targetY;
  let tPos = targetPosition || Position.Left;
  let routingAvoidancePath: string | null | undefined = null;
  let routingLabelX: number | undefined;
  let routingLabelY: number | undefined;

  if (sourceNode && targetNode) {
    const routing = getSmartEdgeRouting(
      sourceNode,
      targetNode,
      sourceHandleId,
      targetHandleId,
      storeNodes,
      sourceRatio,
      targetRatio,
      type,
      { markerStartLength, markerEndLength }
    );
    sx = routing.sourceX;
    sy = routing.sourceY;
    sPos = routing.sourcePos;
    tx = routing.targetX;
    ty = routing.targetY;
    tPos = routing.targetPos;
    routingAvoidancePath = routing.avoidancePath;
    routingLabelX = routing.labelX;
    routingLabelY = routing.labelY;
  }

  let path = '';
  let labelX = routingLabelX ?? (sx + tx) / 2;
  let labelY = routingLabelY ?? (sy + ty) / 2;

  if (routingAvoidancePath) {
    path = routingAvoidancePath;
  } else if (type === 'straight') {
    const [p, lx, ly] = getStraightPath({ sourceX: sx, sourceY: sy, targetX: tx, targetY: ty });
    path = p;
    labelX = lx;
    labelY = ly;
  } else if (type === 'step') {
    const [p, lx, ly] = getSmoothStepPath({
      sourceX: sx,
      sourceY: sy,
      sourcePosition: sPos,
      targetX: tx,
      targetY: ty,
      targetPosition: tPos,
      borderRadius: 0,
    });
    path = p;
    labelX = lx;
    labelY = ly;
  } else if (type === 'smoothstep') {
    const [p, lx, ly] = getSmoothStepPath({
      sourceX: sx,
      sourceY: sy,
      sourcePosition: sPos,
      targetX: tx,
      targetY: ty,
      targetPosition: tPos,
      borderRadius: 12,
    });
    path = p;
    labelX = lx;
    labelY = ly;
  } else {
    // Default / bezier
    const [p, lx, ly] = getSmartBezierPath({
      sourceX: sx,
      sourceY: sy,
      sourcePosition: sPos,
      targetX: tx,
      targetY: ty,
      targetPosition: tPos,
      markerStartLength,
      markerEndLength,
    });
    path = p;
    labelX = lx;
    labelY = ly;
  }

  // Pointer drag handler for endpoint handles
  const handlePointerDown = (
    e: React.PointerEvent<SVGGElement>,
    which: 'source' | 'target'
  ) => {
    if (e.button !== 0 || useDiagramStore.getState().isLocked || useDiagramStore.getState().presentationMode) return;
    e.stopPropagation();
    e.preventDefault();

    dragCleanupRef.current?.();

    const node = which === 'source' ? sourceNode : targetNode;
    if (!node) return;

    const nw = node.measured?.width ?? node.width ?? 150;
    const nh = node.measured?.height ?? node.height ?? 50;
    const allStoreNodes = useDiagramStore.getState().nodes;
    const absPos = getAbsolutePosition(node, allStoreNodes);
    const nx = absPos.x;
    const ny = absPos.y;

    const onPointerMove = (moveEvt: PointerEvent) => {
      const store = useDiagramStore.getState();
      if (store.isLocked || store.presentationMode) {
        cleanup();
        return;
      }
      const flowPos = screenToFlowPosition({ x: moveEvt.clientX, y: moveEvt.clientY });
      const { face, ratio } = projectPointToNodeBox(flowPos.x, flowPos.y, nx, ny, nw, nh);

      const currentEdge = useDiagramStore.getState().edges.find((e) => e.id === id);
      const currentData = (currentEdge?.data as any) || (props.data as any) || {};

      if (which === 'source') {
        useDiagramStore.getState().updateEdge(id, {
          sourceHandle: face,
          data: {
            ...currentData,
            sourceRatio: ratio,
          },
        });
      } else {
        useDiagramStore.getState().updateEdge(id, {
          targetHandle: face,
          data: {
            ...currentData,
            targetRatio: ratio,
          },
        });
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  return (
    <>
      <g onDoubleClick={startLabelEdit} className={!isLocked && !presentationMode ? 'cursor-pointer' : undefined}>
        <BaseEdge
          id={id}
          path={path}
          labelX={labelX}
          labelY={labelY}
          label={isEditing ? undefined : label}
          labelStyle={labelStyle}
          labelShowBg={labelShowBg}
          labelBgStyle={labelBgStyle}
          labelBgPadding={labelBgPadding}
          labelBgBorderRadius={labelBgBorderRadius}
          style={style}
          markerEnd={markerEnd}
          markerStart={markerStart}
          interactionWidth={interactionWidth}
        />
      </g>
      {isEditing && !isLocked && !presentationMode && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: 'all',
            }}
            className="nodrag nopan z-50"
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <input
              ref={inputRef}
              type="text"
              value={draftLabel}
              onChange={(e) => setDraftLabel(e.target.value)}
              onBlur={commitLabelEdit}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitLabelEdit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelLabelEdit();
                }
              }}
              placeholder="Edge label..."
              aria-label="Edit edge label"
              className="min-w-[96px] px-2.5 py-1 text-xs font-semibold text-center rounded-lg border-2 border-blue-500 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 shadow-lg outline-none"
            />
          </div>
        </EdgeLabelRenderer>
      )}
      {selected && !isLocked && !presentationMode && (
        <g className="smart-edge-handles" style={{ pointerEvents: 'all' }}>
          {/* Source endpoint handle */}
          <g
            transform={`translate(${sx}, ${sy})`}
            className="cursor-grab active:cursor-grabbing group/edge-handle"
            onPointerDown={(e) => handlePointerDown(e, 'source')}
            style={{ pointerEvents: 'all' }}
          >
            {/* Invisible expanded hit target */}
            <circle r={14} fill="transparent" />
            {/* Subtle blue halo */}
            <circle r={8} fill="#3b82f6" fillOpacity={0.25} />
            {/* Core handle disc */}
            <circle
              r={5.5}
              fill="#ffffff"
              stroke="#3b82f6"
              strokeWidth={2.5}
              className="transition-transform group-hover/edge-handle:scale-125"
            />
          </g>

          {/* Target endpoint handle */}
          <g
            transform={`translate(${tx}, ${ty})`}
            className="cursor-grab active:cursor-grabbing group/edge-handle"
            onPointerDown={(e) => handlePointerDown(e, 'target')}
            style={{ pointerEvents: 'all' }}
          >
            <circle r={14} fill="transparent" />
            <circle r={8} fill="#3b82f6" fillOpacity={0.25} />
            <circle
              r={5.5}
              fill="#ffffff"
              stroke="#3b82f6"
              strokeWidth={2.5}
              className="transition-transform group-hover/edge-handle:scale-125"
            />
          </g>
        </g>
      )}
    </>
  );
});
