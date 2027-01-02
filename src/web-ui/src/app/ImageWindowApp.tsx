/**
 * ImageWindowApp — 「图片」独立看图窗口根组件（内置看图系统 image-studio）。
 */
import React from 'react';
import { ImageStudioWindow } from '../tools/image-studio/components/ImageStudioWindow';

const ImageWindowApp: React.FC = () => {
  return <ImageStudioWindow />;
};

export default ImageWindowApp;
