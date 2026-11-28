import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC is needed for the decorator metadata Vendure and NestJS rely on.
const plugins = [swc.vite({ jsc: { transform: { useDefineForClassFields: false } } })];

export default defineConfig({
    test: {
        // The e2e suite starts a Vendure server on a fixed port.
        fileParallelism: false,
        projects: [
            {
                plugins,
                test: { name: 'unit', include: ['src/**/*.spec.ts'] },
            },
            {
                plugins,
                test: {
                    name: 'e2e',
                    include: ['e2e/**/*.e2e-spec.ts'],
                    testTimeout: 30_000,
                    hookTimeout: 120_000,
                },
            },
        ],
    },
});
