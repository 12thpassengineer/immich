import { ProgressTracker } from 'src/utils/progress.js';

describe(ProgressTracker.name, () => {
  it('should count what is done and what is left', () => {
    const sut = new ProgressTracker();
    sut.update('thumbnails', 100);
    sut.update('thumbnails', 60);

    expect(sut.get('thumbnails')).toEqual({ total: 100, completed: 40, remaining: 60 });
  });

  it('should grow when more work arrives', () => {
    const sut = new ProgressTracker();
    sut.update('thumbnails', 100);
    sut.update('thumbnails', 60);
    sut.update('thumbnails', 90);

    expect(sut.get('thumbnails')).toEqual({ total: 130, completed: 40, remaining: 90 });
  });

  it('should start again after everything is done', () => {
    const sut = new ProgressTracker();
    sut.update('thumbnails', 100);
    sut.update('thumbnails', 0);
    expect(sut.get('thumbnails')).toBeUndefined();

    sut.update('thumbnails', 5);
    expect(sut.get('thumbnails')).toEqual({ total: 5, completed: 0, remaining: 5 });
  });

  it('should keep different work apart', () => {
    const sut = new ProgressTracker();
    sut.update('thumbnails', 10);
    sut.update('videos', 3);

    expect(sut.get('videos')).toEqual({ total: 3, completed: 0, remaining: 3 });
  });
});
