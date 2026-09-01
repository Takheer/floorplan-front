export type AnalysisEngine = 'server' | 'neural' | 'opencv' | 'classic'

export const shouldUseServerForRaster = (engine: AnalysisEngine, hasRasterFile: boolean) => (
  engine === 'server' && hasRasterFile
)

