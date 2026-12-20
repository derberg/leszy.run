# Fixtures

`runner.jpg` is the NASA photograph of Eileen Collins that scikit-image ships
as `skimage.data.astronaut()`. It is public domain. It stands in for a runner
approaching the camera: a person, upper body, facing the lens.

It is a fixture for the person detector and pipeline tests, not training
data. The digit recognizer never trains on photographs. The torso reader
trains on race photographs, which stay out of git.
